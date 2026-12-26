import { CATEGORIES } from './apis.js';

const useColor = () => process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const red = paint(31);
const green = paint(32);
const yellow = paint(33);
const dim = paint(2);
const bold = paint(1);

const TAG = {
  ok: () => green('✔ DECLARED'),
  missing: () => red('✖ MISSING '),
  invalid: () => red('✖ INVALID '),
  'covered-by-packages': () => yellow('! PACKAGES'),
  'package-manifest': () => red('✖ PKG MFST'),
  unused: () => dim('– UNUSED  '),
};

function usedByLine(c, verbose) {
  const out = [];
  for (const u of c.usedBy) {
    const cov = u.coveredByOwnManifest ? dim(' (declared in its own manifest)') : '';
    out.push(`        used by: ${u.package}${cov} — ${u.symbols.join(', ')}`);
    // Package-manifest problems only matter when the app manifest doesn't declare the category.
    if (!c.declaredReasons) {
      const probs = u.manifestProblems ?? [];
      const shown = verbose ? probs : probs.slice(0, 2);
      for (const p of shown) out.push(yellow(`          ! ${p}`));
      if (shown.length < probs.length) out.push(dim(`          ! …and ${probs.length - shown.length} more (--verbose)`));
    }
    if (u.note) out.push(yellow(`          ! note: ${u.note}`));
    if (verbose) for (const l of u.locations.slice(0, 20)) out.push(dim(`                 ${l.file}:${l.line}  ${l.symbol}`));
  }
  return out;
}

export function printReport(result, { verbose = false } = {}) {
  const out = [];
  out.push(`${bold('rn-privacy-manifest-check')} ${dim(`· ${result.project}`)}`);
  out.push(dim(`manifest: ${result.manifest ?? 'none found (ios/<App>/PrivacyInfo.xcprivacy or expo.ios.privacyManifests)'}`));
  if (result.manifestError) out.push(red(`✖ could not parse the manifest: ${result.manifestError}`));
  if (result.manifestNotInTarget) out.push(red('✖ this file is not in any target of the Xcode project (project.pbxproj), so Xcode does not copy it into the app — add it to the app target'));
  for (const w of result.warnings ?? []) out.push(yellow(`! ${w}`));
  out.push('');

  const incomplete = result.strict && !result.complete;
  const strictLine = red('✖ --strict: the scan is incomplete (see the warnings above), so this result is not a pass.');
  if (!result.categories.length && !result.manifestError && !result.manifestNotInTarget) {
    const msg = `No required reason API usage found in native iOS code (${result.summary.packagesScanned} native packages scanned).`;
    out.push(result.complete ? green(`✔ ${msg}`) : yellow(`! ${msg}`));
    if (incomplete) out.push(strictLine);
    console.log(out.join('\n'));
    return;
  }

  const order = { missing: 0, invalid: 1, 'package-manifest': 2, 'covered-by-packages': 3, ok: 4, unused: 5 };
  for (const c of [...result.categories].sort((a, b) => order[a.status] - order[b.status])) {
    out.push(`${TAG[c.status]()}  ${bold(c.label)} ${dim(c.category)}`);
    if (c.declaredReasons) out.push(`        declared reasons: ${c.declaredReasons.join(', ') || red('(none)')}`);
    if (c.unknownCategory) out.push(red('        not a valid NSPrivacyAccessedAPIType'));
    if (c.invalidReasons?.length) {
      out.push(red(`        not valid for this category: ${c.invalidReasons.join(', ')}`));
      out.push(`        valid codes: ${Object.keys(CATEGORIES[c.category].reasons).join(', ')}`);
    }
    out.push(...usedByLine(c, verbose));
    if (c.status === 'package-manifest') {
      out.push('        a package manifest declares it, but it is not bundled with the code that uses it, or its reason codes are invalid —');
      out.push('        it cannot be relied on. Declare the category in your app manifest, or fix the package (patch its podspec / manifest).');
    }
    if (c.status === 'missing' || c.status === 'package-manifest') {
      const def = CATEGORIES[c.category];
      out.push(`        fix:  add ${c.category} with a reason that matches your use, e.g. ${bold(def.suggested)}`);
      out.push(dim(`              ${def.suggested}: ${def.reasons[def.suggested]}`));
    }
    if (c.status === 'covered-by-packages') {
      out.push(dim('        each package or extension declares it in its own manifest — make sure those manifests are bundled into your app'));
      out.push(dim('        (or add the category to your app manifest to be safe)'));
    }
    if (c.status === 'unused') out.push(dim('        declared, but no usage found in scanned native code'));
    out.push('');
  }

  const s = result.summary;
  if (result.ok) {
    const line = `Every required reason API category in use is covered (${s.packagesScanned} native packages scanned).`;
    out.push(result.complete ? green(`✔ ${line}`) : yellow(`! ${line} The scan was incomplete — see the warnings above.`));
  } else {
    const parts = [];
    if (s.missing) parts.push(`${s.missing} missing`);
    if (s.invalid) parts.push(`${s.invalid} invalid`);
    if (s.packageManifest) parts.push(`${s.packageManifest} relying on an unbundled/invalid package manifest`);
    if (result.manifestError) parts.push('manifest could not be parsed');
    if (result.manifestNotInTarget) parts.push('manifest is not in an Xcode target');
    if (parts.length) out.push(red(`✖ Privacy manifest needs changes: ${parts.join(', ')} (${s.packagesScanned} native packages scanned).`));
    if (incomplete) out.push(strictLine);
  }
  if (!verbose) out.push(dim('Run with --verbose to see file and line for each API use.'));
  console.log(out.join('\n'));
}

/** XML snippet with the missing categories, ready to paste into PrivacyInfo.xcprivacy. */
export function snippet(result) {
  const missing = result.categories.filter((c) => c.status === 'missing' || c.status === 'package-manifest');
  if (!missing.length) return '';
  const dicts = missing.map((c) => `\t\t<dict>
\t\t\t<key>NSPrivacyAccessedAPIType</key>
\t\t\t<string>${c.category}</string>
\t\t\t<key>NSPrivacyAccessedAPITypeReasons</key>
\t\t\t<array>
\t\t\t\t<string>${c.suggestedReason}</string>
\t\t\t</array>
\t\t</dict>`).join('\n');
  return `<!-- Add inside the NSPrivacyAccessedAPITypes <array> of your PrivacyInfo.xcprivacy.
     Check each reason code matches how your app uses the API. -->
${dicts}`;
}
