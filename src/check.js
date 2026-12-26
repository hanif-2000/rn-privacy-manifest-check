// Compares API usage with what the app's privacy manifest declares.

import path from 'node:path';
import { CATEGORIES, CATEGORY_KEYS } from './apis.js';
import { scanProject, coverageFor, relPath } from './scan.js';

const slash = (p) => p.split(path.sep).join('/');

/**
 * Statuses:
 *   ok                   used, declared in the app manifest with valid reasons
 *   missing              used, not declared, and not covered by the packages
 *   invalid              declared with bad/no reason codes, or unknown category
 *   covered-by-packages  not in the app manifest, but every using package
 *                        bundles its own manifest declaring it with valid codes
 *   package-manifest     not in the app manifest; a package has a manifest that
 *                        declares it, but it isn't bundled by its podspec or has
 *                        invalid reason codes — so it can't be relied on
 *   unused               declared, no usage found
 * Failing: missing, invalid, package-manifest, a manifest that can't be parsed,
 * and a manifest that is in ios/ but not in any target of the Xcode project.
 * With `strict`, an incomplete scan (nothing scanned, or pods from
 * Podfile.lock that could not be scanned) fails too.
 *
 * @param {string} projectDir
 * @param {{manifest?: string, pods?: boolean, strict?: boolean}} [opts]
 */
export function checkPrivacyManifest(projectDir, opts = {}) {
  const root = path.resolve(projectDir);
  const { app, units, notScanned, discovery } = scanProject(root, opts);
  const categories = [];

  for (const key of CATEGORY_KEYS) {
    const users = units.filter((u) => u.usage.has(key));
    const declaredReasons = app.declared.get(key);
    const declared = declaredReasons !== undefined;
    if (!users.length && !declared) continue;

    const usedBy = users.map((u) => {
      const hits = u.usage.get(key);
      const { covered, problems } = coverageFor(u, key, hits, root);
      const entry = {
        package: u.name,
        kind: u.kind,
        coveredByOwnManifest: covered,
        manifestProblems: problems,
        symbols: [...new Set(hits.map((h) => h.symbol))],
        locations: hits.map((h) => ({ file: slash(relPath(root, h.file)), line: h.line, symbol: h.symbol })),
      };
      // The app manifest's declaration decides the result, but an extension is a
      // separate bundle: say so when its own manifest does not cover the use.
      if (declared && u.kind === 'extension' && !covered) {
        entry.note = u.manifests.length
          ? 'this extension\'s own PrivacyInfo.xcprivacy does not cover this category (not declared, invalid reason codes, or it could not be parsed) — the result above relies on the app manifest; an extension is a separate bundle, so declare it there too'
          : 'this extension has no PrivacyInfo.xcprivacy of its own — the result above relies on the app manifest; an extension is a separate bundle, so consider adding a manifest to its target';
      }
      return entry;
    });

    const validCodes = Object.keys(CATEGORIES[key].reasons);
    const invalidReasons = (declaredReasons ?? []).filter((r) => !validCodes.includes(r));

    let status;
    if (declared && invalidReasons.length) status = 'invalid';
    else if (declared && declaredReasons.length === 0) status = 'invalid';
    else if (declared) status = users.length ? 'ok' : 'unused';
    else if (usedBy.every((u) => u.coveredByOwnManifest)) status = 'covered-by-packages';
    else if (usedBy.every((u) => u.coveredByOwnManifest || u.manifestProblems.length)) status = 'package-manifest';
    else status = 'missing';

    categories.push({
      category: key,
      label: CATEGORIES[key].label,
      status,
      declaredReasons: declaredReasons ?? null,
      invalidReasons,
      suggestedReason: CATEGORIES[key].suggested,
      usedBy,
    });
  }

  // Unknown category strings in the app manifest.
  for (const key of app.declared.keys()) {
    if (!CATEGORIES[key]) {
      categories.push({ category: key, label: key, status: 'invalid', declaredReasons: app.declared.get(key), invalidReasons: [], unknownCategory: true, usedBy: [] });
    }
  }

  const failingStatuses = new Set(['missing', 'invalid', 'package-manifest']);
  const failing = categories.filter((c) => failingStatuses.has(c.status));
  const nativeUnits = units.filter((u) => u.kind !== 'app' && u.kind !== 'extension');
  const warnings = [...(app.notes ?? [])];
  const list = (names) => (names.length > 8 ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more` : names.join(', '));
  for (const n of notScanned.filter((x) => x.reason === 'path-missing')) {
    warnings.push(`Podfile.lock points ${n.pod} at ${n.path}, which does not exist — it was not scanned. Run \`npm install\` (and \`pod install\`) first.`);
  }
  const noPods = notScanned.filter((x) => x.reason === 'no-pods-folder').map((x) => x.pod);
  if (noPods.length) warnings.push(`ios/Pods not found — ${noPods.length} pod(s) in Podfile.lock were not scanned: ${list(noPods)}. Run \`pod install\` first.`);
  const notInPods = notScanned.filter((x) => x.reason === 'not-in-pods').map((x) => x.pod);
  if (notInPods.length) warnings.push(`${notInPods.length} pod(s) in Podfile.lock are not in ios/Pods and were not scanned: ${list(notInPods)}. Run \`pod install\` again.`);
  const manifestNotInTarget = Boolean(app.notInTarget);
  const complete = nativeUnits.length > 0 && notScanned.length === 0;
  if (nativeUnits.length === 0) {
    warnings.push('0 native packages were scanned — no ios/Podfile.lock pods, no ios/Pods and no node_modules package with a .podspec. '
      + 'Run `npm install` and `pod install` first, or point the tool at the app folder; this result does not cover your dependencies.');
  }
  return {
    project: root,
    manifest: app.source,
    manifestError: app.error ?? null,
    manifestNotInTarget,
    discovery,
    warnings,
    notScanned,
    complete,
    strict: Boolean(opts.strict),
    summary: {
      categoriesUsed: categories.filter((c) => c.usedBy.length).length,
      ok: categories.filter((c) => c.status === 'ok').length,
      missing: categories.filter((c) => c.status === 'missing').length,
      invalid: categories.filter((c) => c.status === 'invalid').length,
      packageManifest: categories.filter((c) => c.status === 'package-manifest').length,
      coveredByPackages: categories.filter((c) => c.status === 'covered-by-packages').length,
      unused: categories.filter((c) => c.status === 'unused').length,
      packagesScanned: nativeUnits.length,
      podsNotScanned: notScanned.length,
    },
    ok: failing.length === 0 && !app.error && !manifestNotInTarget && !(opts.strict && !complete),
    categories,
  };
}
