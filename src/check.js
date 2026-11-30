// Compares API usage with what the app's privacy manifest declares.

import path from 'node:path';
import { CATEGORIES, CATEGORY_KEYS } from './apis.js';
import { scanProject, coverageFor } from './scan.js';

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
 * Failing: missing, invalid, package-manifest (and a manifest that can't be parsed).
 *
 * @param {string} projectDir
 * @param {{manifest?: string, pods?: boolean}} [opts]
 */
export function checkPrivacyManifest(projectDir, opts = {}) {
  const root = path.resolve(projectDir);
  const { app, units, discovery } = scanProject(root, opts);
  const categories = [];

  for (const key of CATEGORY_KEYS) {
    const users = units.filter((u) => u.usage.has(key));
    const declaredReasons = app.declared.get(key);
    const declared = declaredReasons !== undefined;
    if (!users.length && !declared) continue;

    const usedBy = users.map((u) => {
      const hits = u.usage.get(key);
      const { covered, problems } = coverageFor(u, key, hits, root);
      return {
        package: u.name,
        kind: u.kind,
        coveredByOwnManifest: covered,
        manifestProblems: problems,
        symbols: [...new Set(hits.map((h) => h.symbol))],
        locations: hits.map((h) => ({ file: path.relative(root, h.file), line: h.line, symbol: h.symbol })),
      };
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
  const nativeUnits = units.filter((u) => u.kind !== 'app');
  const warnings = [...(app.notes ?? [])];
  if (nativeUnits.length === 0) {
    warnings.push('0 native packages were scanned — no ios/Podfile.lock pods, no ios/Pods and no node_modules package with a .podspec. '
      + 'Run `npm install` and `pod install` first, or point the tool at the app folder; this result does not cover your dependencies.');
  }
  return {
    project: root,
    manifest: app.source,
    manifestError: app.error ?? null,
    discovery,
    warnings,
    summary: {
      categoriesUsed: categories.filter((c) => c.usedBy.length).length,
      ok: categories.filter((c) => c.status === 'ok').length,
      missing: categories.filter((c) => c.status === 'missing').length,
      invalid: categories.filter((c) => c.status === 'invalid').length,
      packageManifest: categories.filter((c) => c.status === 'package-manifest').length,
      coveredByPackages: categories.filter((c) => c.status === 'covered-by-packages').length,
      unused: categories.filter((c) => c.status === 'unused').length,
      packagesScanned: nativeUnits.length,
    },
    ok: failing.length === 0 && !app.error,
    categories,
  };
}
