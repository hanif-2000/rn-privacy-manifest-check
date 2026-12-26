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

const STATUS_MD = {
  ok: 'Declared',
  missing: '**Missing**',
  invalid: '**Invalid**',
  'package-manifest': '**Package manifest not usable**',
  'covered-by-packages': 'Covered by packages',
  unused: 'Unused',
};

/** Text for a Markdown table cell or line: no table breaks, no line breaks, no HTML. */
export const mdEscape = (s) => String(s)
  .replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/([`*_[\]])/g, '\\$1').replace(/\s*\r?\n\s*/g, ' ');

/** What --write did, as lines of plain text. */
export function writeLines(write) {
  if (!write) return [];
  if (write.error) return [`--write: nothing was written — ${write.error}`];
  if (!write.added.length) return ['--write: nothing to add.'];
  return [
    `--write: added ${write.added.length} ${write.added.length === 1 ? 'category' : 'categories'} to ${write.file}`,
    ...write.added.map((a) => `  + ${a.category}  reason ${a.reasons.join(', ')} — ${a.reasons.map((r) => CATEGORIES[a.category].reasons[r]).join(' ')}`),
    'REVIEW THE REASON CODES. Each one is only the most common code for its category, not a statement about your app.',
    'Apple requires the reason to match how your app really uses the API: open the file and change any code that does not fit.',
  ];
}

/**
 * The report as GitHub-flavoured Markdown (for a pull request comment or a
 * job summary). `opts.snippet` adds the XML for the missing categories in a
 * fenced block; `opts.verbose` lists file and line; `opts.write` is what --write did.
 */
export function markdownReport(result, { verbose = false, snippet: withSnippet = false, write } = {}) {
  const s = result.summary;
  const out = ['## Privacy manifest check', ''];
  const parts = [];
  if (s.missing) parts.push(`${s.missing} missing`);
  if (s.invalid) parts.push(`${s.invalid} invalid`);
  if (s.packageManifest) parts.push(`${s.packageManifest} relying on an unbundled/invalid package manifest`);
  if (result.manifestError) parts.push('manifest could not be parsed');
  if (result.manifestNotInTarget) parts.push('manifest is not in an Xcode target');
  if (result.strict && !result.complete) parts.push('--strict: the scan is incomplete');
  const scanned = `${s.packagesScanned} native packages scanned`;
  if (result.ok) out.push(`**Passed** — ${result.categories.length ? 'every required reason API category in use is covered' : 'no required reason API usage found'} (${scanned})${result.complete ? '.' : '. The scan was incomplete — see the warnings.'}`);
  else out.push(`**Failed** — ${mdEscape(parts.join(', '))} (${scanned}).`);
  out.push('', `- Manifest: ${result.manifest ? `\`${String(result.manifest).replace(/`/g, "'")}\`` : 'none found'}`);
  if (result.manifestError) out.push(`- Could not parse the manifest: ${mdEscape(result.manifestError)}`);
  if (result.manifestNotInTarget) out.push('- The manifest is not in any target of the Xcode project, so Xcode does not copy it into the app.');
  for (const w of result.warnings ?? []) out.push(`- Warning: ${mdEscape(w)}`);
  for (const l of writeLines(write)) out.push(`- ${mdEscape(l.trim().replace(/^\+ /, ''))}`);

  if (result.categories.length) {
    const order = { missing: 0, invalid: 1, 'package-manifest': 2, 'covered-by-packages': 3, ok: 4, unused: 5 };
    out.push('', '| Category | Status | Declared reasons | Used by |', '| --- | --- | --- | --- |');
    const details = [];
    for (const c of [...result.categories].sort((a, b) => order[a.status] - order[b.status])) {
      const reasons = c.declaredReasons ? (c.declaredReasons.map((r) => mdEscape(r)).join(', ') || '(none)') : '—';
      const users = c.usedBy.map((u) => `${mdEscape(u.package)}${u.coveredByOwnManifest ? ' (own manifest)' : ''}: ${mdEscape(u.symbols.join(', '))}`).join('<br>') || '—';
      const name = c.unknownCategory ? mdEscape(c.category) : `${mdEscape(c.label)}<br>\`${c.category}\``;
      out.push(`| ${name} | ${STATUS_MD[c.status]} | ${reasons} | ${users} |`);
      const label = mdEscape(c.label);
      if (c.unknownCategory) details.push(`- ${label}: not a valid NSPrivacyAccessedAPIType.`);
      if (c.invalidReasons?.length) details.push(`- ${label}: not valid for this category: ${mdEscape(c.invalidReasons.join(', '))}. Valid codes: ${Object.keys(CATEGORIES[c.category].reasons).join(', ')}.`);
      if (c.status === 'missing' || c.status === 'package-manifest') {
        const def = CATEGORIES[c.category];
        details.push(`- ${label}: add \`${c.category}\` with a reason that matches your use, e.g. \`${def.suggested}\` (${mdEscape(def.reasons[def.suggested])})`);
      }
      for (const u of c.usedBy) {
        if (!c.declaredReasons) for (const p of u.manifestProblems ?? []) details.push(`- ${label}, ${mdEscape(u.package)}: ${mdEscape(p)}`);
        if (u.note) details.push(`- ${label}, ${mdEscape(u.package)}: note: ${mdEscape(u.note)}`);
        if (verbose) for (const l of u.locations.slice(0, 20)) details.push(`- ${label}, ${mdEscape(u.package)}: \`${String(l.file).replace(/`/g, "'")}:${l.line}\` ${mdEscape(l.symbol)}`);
      }
    }
    if (details.length) out.push('', ...details);
  }
  if (withSnippet) {
    const xml = snippet(result);
    if (xml) out.push('', '```xml', xml, '```');
  }
  return out.join('\n');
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
