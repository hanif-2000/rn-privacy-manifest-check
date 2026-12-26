// Tests for 0.4.0: --markdown, --write, the GitHub Action and packaging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { checkPrivacyManifest, markdownReport, writeMissingCategories, addEntriesToManifest, parsePlist, declaredApis } from '../src/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'rn-privacy-manifest-check.js');
const P = 'NSPrivacyAccessedAPICategory';
const UD = `${P}UserDefaults`;
const BOOT = `${P}SystemBootTime`;
const DISK = `${P}DiskSpace`;
const USES_UD = 'void x(void){ [NSUserDefaults standardUserDefaults]; }\n';
const USES_BOOT = 'void y(void){ mach_absolute_time(); }\n';

/** Write {relativePath: content} into a fresh temp dir. */
function tree(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rnpm40-')));
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  }
  return root;
}
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
const cat = (r, key) => r.categories.find((c) => c.category === key);
const manifestPath = (root) => path.join(root, 'ios', 'MyApp', 'PrivacyInfo.xcprivacy');
const read = (root) => fs.readFileSync(manifestPath(root), 'utf8');
const declared = (root) => Object.fromEntries(declaredApis(parsePlist(read(root)), { root: true }));

/** One entry of NSPrivacyAccessedAPITypes, indented the way Xcode writes it. */
const entry = (category, reason, indent, unit, eol) => [
  `${indent}<dict>`,
  `${indent}${unit}<key>NSPrivacyAccessedAPIType</key>`,
  `${indent}${unit}<string>${category}</string>`,
  `${indent}${unit}<key>NSPrivacyAccessedAPITypeReasons</key>`,
  `${indent}${unit}<array>`,
  `${indent}${unit}${unit}<string>${reason}</string>`,
  `${indent}${unit}</array>`,
  `${indent}</dict>`,
].join(eol) + eol;

/** A manifest that declares disk space, with a comment and another key. `unit` is one indentation step. */
function manifest(unit, eol, entries = entry(DISK, 'E174.1', unit + unit, unit, eol)) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `${unit}<key>NSPrivacyTracking</key>`,
    `${unit}<false/>`,
    `${unit}<!-- reviewed by legal, do not touch -->`,
    `${unit}<key>NSPrivacyAccessedAPITypes</key>`,
    `${unit}<array>`,
  ].join(eol) + eol + entries + [`${unit}</array>`, `${unit}<key>NSPrivacyCollectedDataTypes</key>`, `${unit}<array/>`, '</dict>', '</plist>', ''].join(eol);
}
const project = (xml, extra = {}) => tree({
  'ios/MyApp/AppDelegate.m': USES_UD,
  'ios/MyApp/Timer.m': USES_BOOT,
  ...(xml === null ? {} : { 'ios/MyApp/PrivacyInfo.xcprivacy': xml }),
  ...extra,
});

// --- 1. --markdown ------------------------------------------------------------

test('markdown: heading, one-line result, a table row per category, and the fix lines', () => {
  const root = project(manifest('\t', '\n'));
  const md = markdownReport(checkPrivacyManifest(root));
  const lines = md.split('\n');
  assert.equal(lines[0], '## Privacy manifest check');
  assert.match(lines[2], /^\*\*Failed\*\* — 2 missing \(0 native packages scanned\)\.$/);
  assert.ok(lines.includes('| Category | Status | Declared reasons | Used by |'));
  assert.ok(lines.includes(`| User defaults<br>\`${UD}\` | **Missing** | — | your app (ios/): UserDefaults |`));
  assert.ok(lines.includes(`| Disk space<br>\`${DISK}\` | Unused | E174.1 | — |`));
  assert.ok(lines.some((l) => l.startsWith(`- User defaults: add \`${UD}\` with a reason that matches your use, e.g. \`CA92.1\``)));
  assert.ok(md.includes(`- Manifest: \`${manifestPath(root)}\``));
  // Every table row has the same number of cells.
  for (const row of lines.filter((l) => l.startsWith('| '))) assert.equal(row.split(/(?<!\\)\|/).length, 6, row);
});

test('markdown: a passing project says so', () => {
  const root = project(manifest('\t', '\n', entry(UD, 'CA92.1', '\t\t', '\t', '\n') + entry(BOOT, '35F9.1', '\t\t', '\t', '\n')));
  const md = markdownReport(checkPrivacyManifest(root));
  assert.match(md, /^\*\*Passed\*\* — every required reason API category in use is covered/m);
  assert.match(md, /\| \*{0}Declared \| CA92\.1 \|/);
});

test('markdown: | and line breaks in names, reasons and messages cannot break the table', () => {
  const r = checkPrivacyManifest(project(manifest('\t', '\n')));
  const c = cat(r, UD);
  c.usedBy[0].package = 'evil|pkg\nsecond line <b>x</b>';
  c.usedBy[0].symbols = ['a|b'];
  c.usedBy[0].manifestProblems = ['problem | with\r\na break'];
  cat(r, DISK).declaredReasons = ['E174.1|x\ny'];
  r.warnings.push('warn | one\ntwo');
  const md = markdownReport(r);
  const row = md.split('\n').find((l) => l.includes('evil'));
  assert.ok(row.startsWith('| User defaults'), row);
  assert.equal(row.split(/(?<!\\)\|/).length, 6, row);
  assert.ok(row.includes('evil\\|pkg second line &lt;b&gt;x&lt;/b&gt;: a\\|b'), row);
  assert.ok(md.includes('E174.1\\|x y'));
  assert.ok(md.includes('- Warning: warn \\| one two'));
  assert.ok(md.includes('problem \\| with a break'));
  assert.doesNotMatch(md, /<b>/);
});

test('cli: --markdown prints Markdown without colour codes and keeps the exit code', () => {
  const failing = project(manifest('\t', '\n'));
  const r = spawnSync(process.execPath, [BIN, failing, '--markdown'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '', FORCE_COLOR: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^## Privacy manifest check\n/);
  assert.doesNotMatch(r.stdout, /\x1b\[/);
  assert.doesNotMatch(r.stdout, /```/);
  const passing = project(manifest('\t', '\n', entry(UD, 'CA92.1', '\t\t', '\t', '\n') + entry(BOOT, '35F9.1', '\t\t', '\t', '\n')));
  assert.equal(run(passing, '--markdown').status, 0);
  assert.equal(run(passing, '--markdown', '--strict').status, 1);
  assert.match(run(passing, '--markdown', '--strict').stdout, /--strict: the scan is incomplete/);
});

test('cli: --markdown --snippet puts the XML in a fenced block; --verbose lists file and line', () => {
  const root = project(manifest('\t', '\n'));
  const out = run(root, '--markdown', '--snippet', '--verbose').stdout;
  const fence = /```xml\n([\s\S]*?)\n```/.exec(out);
  assert.ok(fence, out);
  assert.match(fence[1], new RegExp(`<string>${UD}</string>`));
  assert.match(fence[1], /<string>CA92\.1<\/string>/);
  assert.ok(out.includes('`ios/MyApp/AppDelegate.m:1` UserDefaults'));
  // Nothing missing: no empty block.
  const passing = project(manifest('\t', '\n', entry(UD, 'CA92.1', '\t\t', '\t', '\n') + entry(BOOT, '35F9.1', '\t\t', '\t', '\n')));
  assert.doesNotMatch(run(passing, '--markdown', '--snippet').stdout, /```/);
});

test('cli: --json and --markdown together are a usage error (exit 2), in either order', () => {
  const root = project(manifest('\t', '\n'));
  for (const args of [['--json', '--markdown'], ['--markdown', '--json']]) {
    const r = run(root, ...args);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /--json and --markdown cannot be used together/);
  }
});

// --- 2. --write -----------------------------------------------------------------

test('write: adds only the missing categories, keeping CRLF, 4-space indentation and every other byte', () => {
  const before = manifest('    ', '\r\n');
  const root = project(before);
  const r = run(root, '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // Exactly the old file with two entries inserted before the array's closing tag.
  const added = entry(BOOT, '35F9.1', '        ', '    ', '\r\n') + entry(UD, 'CA92.1', '        ', '    ', '\r\n');
  const expected = manifest('    ', '\r\n', entry(DISK, 'E174.1', '        ', '    ', '\r\n') + added);
  assert.equal(read(root), expected);
  assert.equal(read(root).replace(added, ''), before);
  assert.doesNotMatch(read(root), /[^\r]\n/); // no bare LF slipped in
  assert.match(r.stdout, /--write: added 2 categories to /);
  assert.match(r.stdout, /REVIEW THE REASON CODES/);
  assert.match(r.stdout, /\+ NSPrivacyAccessedAPICategoryUserDefaults {2}reason CA92\.1/);
  // No temporary file is left behind.
  assert.deepEqual(fs.readdirSync(path.dirname(manifestPath(root))).sort(), ['AppDelegate.m', 'PrivacyInfo.xcprivacy', 'Timer.m']);
});

test('write: tabs and LF stay tabs and LF; what it writes is what --snippet prints', () => {
  const root = project(manifest('\t', '\n'));
  const snippetText = run(root, '--snippet').stdout;
  assert.equal(run(root, '--write').status, 0);
  const added = entry(BOOT, '35F9.1', '\t\t', '\t', '\n') + entry(UD, 'CA92.1', '\t\t', '\t', '\n');
  assert.equal(read(root), manifest('\t', '\n', entry(DISK, 'E174.1', '\t\t', '\t', '\n') + added));
  assert.ok(snippetText.includes(added.trimEnd()), 'the snippet and the written entries are the same text');
  assert.doesNotMatch(read(root), /\r/);
});

test('write: a second run changes nothing', () => {
  const root = project(manifest('  ', '\n'));
  assert.equal(run(root, '--write').status, 0);
  const once = fs.readFileSync(manifestPath(root));
  const mtime = fs.statSync(manifestPath(root)).mtimeMs;
  const again = run(root, '--write');
  assert.equal(again.status, 0);
  assert.match(again.stdout, /--write: nothing to add\./);
  assert.doesNotMatch(again.stdout, /REVIEW THE REASON CODES/);
  assert.ok(fs.readFileSync(manifestPath(root)).equals(once));
  assert.equal(fs.statSync(manifestPath(root)).mtimeMs, mtime);
});

test('write: an entry with invalid reason codes is left alone, and still fails the check', () => {
  const bad = entry(UD, 'ZZZZ.9', '\t\t', '\t', '\n');
  const root = project(manifest('\t', '\n', bad));
  const r = run(root, '--write', '--json');
  const json = JSON.parse(r.stdout);
  assert.equal(r.status, 1);
  assert.deepEqual(json.write.added, [{ category: BOOT, reasons: ['35F9.1'] }]);
  assert.equal(cat(json, UD).status, 'invalid');
  assert.deepEqual(declared(root), { [UD]: ['ZZZZ.9'], [BOOT]: ['35F9.1'] });
  assert.ok(read(root).includes(bad));
});

test('write: --json reports the file and the entries, and the result describes the file after writing', () => {
  const root = project(manifest('\t', '\n'));
  const r = run(root, '--write', '--json');
  assert.equal(r.status, 0);
  const json = JSON.parse(r.stdout);
  assert.equal(json.write.file, manifestPath(root));
  assert.deepEqual(json.write.added, [{ category: BOOT, reasons: ['35F9.1'] }, { category: UD, reasons: ['CA92.1'] }]);
  assert.equal('error' in json.write, false);
  assert.equal(json.ok, true);
  assert.equal(json.summary.missing, 0);
  assert.equal(cat(json, UD).status, 'ok');
  assert.equal('write' in JSON.parse(run(root, '--json').stdout), false);
});

test('write: an empty array, a missing key, an empty root and a one-line file are all handled', () => {
  const cases = {
    'self-closed array': '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>NSPrivacyTracking</key>\n\t<false/>\n\t<key>NSPrivacyAccessedAPITypes</key>\n\t<array/>\n</dict>\n</plist>\n',
    'open empty array': '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>NSPrivacyAccessedAPITypes</key>\n\t<array>\n\t</array>\n</dict>\n</plist>\n',
    'no key': '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>NSPrivacyTracking</key>\n  <false/>\n</dict>\n</plist>\n',
    'empty root': '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict/>\n</plist>\n',
    'one line': '<plist version="1.0"><dict><key>NSPrivacyTracking</key><false/><key>NSPrivacyAccessedAPITypes</key><array></array></dict></plist>',
    'one line, self-closed': '<plist version="1.0"><dict><key>NSPrivacyAccessedAPITypes</key><array/><key>NSPrivacyTracking</key><true/></dict></plist>',
  };
  for (const [name, xml] of Object.entries(cases)) {
    const root = project(xml);
    const r = run(root, '--write');
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    assert.deepEqual(declared(root), { [BOOT]: ['35F9.1'], [UD]: ['CA92.1'] }, name);
    const after = parsePlist(read(root));
    const before = parsePlist(xml);
    if ('NSPrivacyTracking' in before) assert.equal(after.NSPrivacyTracking, before.NSPrivacyTracking, name);
    assert.equal(read(root).includes('\n'), xml.includes('\n'), `${name}: a one-line file stays one line`);
    // Idempotent in every layout.
    const once = read(root);
    run(root, '--write');
    assert.equal(read(root), once, name);
  }
  // The "no key" case keeps the file's own 2-space indentation.
  const twoSpace = project(cases['no key']);
  run(twoSpace, '--write');
  assert.ok(read(twoSpace).includes('\n  <key>NSPrivacyAccessedAPITypes</key>\n  <array>\n    <dict>\n      <key>NSPrivacyAccessedAPIType</key>\n'), read(twoSpace));
});

test('write: a binary plist is refused and not touched', () => {
  const binary = Buffer.concat([Buffer.from('bplist00'), Buffer.from([0xd1, 0x01, 0x02, 0x5f, 0x10, 0x19]), Buffer.from('NSPrivacyAccessedAPITypes'), Buffer.from([0xa0, 0x08, 0x0b, 0x00, 0x1b])]);
  const root = project(binary);
  const r = run(root, '--write');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--write: nothing was written — .*binary plist/);
  assert.ok(fs.readFileSync(manifestPath(root)).equals(binary));
  const json = JSON.parse(run(root, '--write', '--json').stdout);
  assert.deepEqual(json.write.added, []);
  assert.match(json.write.error, /binary plist/);
  assert.ok(fs.readFileSync(manifestPath(root)).equals(binary));
});

test('write: a manifest that cannot be parsed, or has the key twice, is refused and not touched', () => {
  const broken = '<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n\t<key>NSPrivacyAccessedAPITypes</key>\n\t<array>\n</dict>\n</plist>\n';
  const twice = '<plist version="1.0">\n<dict>\n\t<key>NSPrivacyAccessedAPITypes</key>\n\t<array/>\n\t<key>NSPrivacyAccessedAPITypes</key>\n\t<array>\n\t</array>\n</dict>\n</plist>\n';
  const notArray = '<plist version="1.0">\n<dict>\n\t<key>Other</key>\n\t<string>x</string>\n</dict>\n</plist>\n'.replace('Other', 'NSPrivacyTracking');
  for (const [xml, status] of [[broken, 1], [twice, 1]]) {
    const root = project(xml);
    const r = run(root, '--write');
    assert.equal(r.status, status, r.stdout);
    assert.match(r.stdout, /--write: nothing was written — /);
    assert.equal(read(root), xml);
  }
  // Sanity: a readable manifest with other keys only is written to.
  const ok = project(notArray);
  assert.equal(run(ok, '--write').status, 0);
  assert.throws(() => addEntriesToManifest(twice, [{ category: UD, reasons: ['CA92.1'] }]), /appears twice/);
  assert.throws(() => addEntriesToManifest('bplist00\u0001', [{ category: UD, reasons: ['CA92.1'] }]), /binary plist/);
  assert.throws(() => addEntriesToManifest(manifest('\t', '\n'), [{ category: DISK, reasons: ['E174.1'] }]), /already declared/);
});

test('write: with no manifest it creates nothing and says what to do', () => {
  const root = project(null);
  const r = run(root, '--write');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--write: nothing was written — no PrivacyInfo\.xcprivacy was found, and --write does not create one/);
  assert.equal(fs.existsSync(manifestPath(root)), false);
  assert.deepEqual(fs.readdirSync(path.join(root, 'ios', 'MyApp')).sort(), ['AppDelegate.m', 'Timer.m']);
  const w = writeMissingCategories(checkPrivacyManifest(root));
  assert.equal(w.file, null);
  assert.deepEqual(w.added, []);
});

test('write: an Expo app.json manifest is not edited', () => {
  const appJson = JSON.stringify({ expo: { ios: { privacyManifests: { NSPrivacyAccessedAPITypes: [] } } } }, null, 2);
  const root = tree({
    'app.json': appJson,
    'node_modules/rn-x/package.json': JSON.stringify({ name: 'rn-x', version: '1.0.0' }),
    'node_modules/rn-x/rn-x.podspec': 'Pod::Spec.new\n',
    'node_modules/rn-x/ios/X.m': USES_UD,
  });
  const r = run(root, '--write');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--write: nothing was written — the manifest comes from app\.json/);
  assert.equal(fs.readFileSync(path.join(root, 'app.json'), 'utf8'), appJson);
});

test('write: --manifest chooses the file that is written', () => {
  const root = project(manifest('\t', '\n'), { 'other/PrivacyInfo.xcprivacy': manifest('\t', '\n') });
  const other = path.join(root, 'other', 'PrivacyInfo.xcprivacy');
  const untouched = read(root);
  const r = run(root, '--manifest', other, '--write', '--json');
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).write.file, other);
  assert.equal(read(root), untouched);
  assert.match(fs.readFileSync(other, 'utf8'), new RegExp(`<string>${UD}</string>`));
});

test('write: --markdown mentions what was written and the review reminder', () => {
  const root = project(manifest('\t', '\n'));
  const out = run(root, '--write', '--markdown').stdout;
  assert.match(out, /^\*\*Passed\*\*/m);
  assert.match(out, /- --write: added 2 categories to /);
  assert.match(out, /- REVIEW THE REASON CODES/);
});

// --- 3. GitHub Action ---------------------------------------------------------------

const ACTION = fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8').replace(/\r\n/g, '\n');
/** The text of the composite step's `run: |` block, without its indentation. */
function actionScript() {
  const lines = ACTION.split('\n');
  const start = lines.findIndex((l) => /^\s*run: \|$/.test(l));
  const indent = /^\s*/.exec(lines[start + 1])[0];
  const body = [];
  for (const l of lines.slice(start + 1)) { if (l.trim() && !l.startsWith(indent)) break; body.push(l.slice(indent.length)); }
  return body.join('\n');
}

test('action: composite, the documented inputs, no write input, and every input is used through env', () => {
  assert.match(ACTION, /^runs:\n {2}using: 'composite'$/m);
  const inputs = [...ACTION.slice(ACTION.indexOf('inputs:'), ACTION.indexOf('runs:')).matchAll(/^ {2}([a-z]+):$/gm)].map((m) => m[1]);
  assert.deepEqual(inputs, ['path', 'manifest', 'strict', 'summary', 'args']);
  assert.match(ACTION, /^ {4}default: '\.'$/m);
  const script = actionScript();
  // Inputs reach the script as environment variables only.
  assert.doesNotMatch(script, /\$\{\{/);
  for (const name of inputs) {
    const env = new RegExp(`^ {8}(RNPMC_[A-Z]+): \\$\\{\\{ inputs\\.${name} \\}\\}$`, 'm').exec(ACTION);
    assert.ok(env, `input ${name} is passed through env`);
    assert.ok(script.includes(`$${env[1]}`) || script.includes(`\${${env[1]}`), `input ${name} is used by the script`);
  }
  assert.equal([...ACTION.matchAll(/\$\{\{ inputs\./g)].length, inputs.length);
  assert.ok(script.includes('node "$cli"'));
  assert.ok(script.includes('cli="$GITHUB_ACTION_PATH/bin/rn-privacy-manifest-check.js"'));
  assert.ok(script.includes('"$GITHUB_STEP_SUMMARY"'));
});

test('action: the script exits with the CLI\'s code, writes the Markdown summary and refuses --write', (t) => {
  if (process.platform === 'win32' || spawnSync('bash', ['--version']).status !== 0) { t.skip('needs bash'); return; }
  const failing = project(manifest('\t', '\n'));
  const passing = project(manifest('\t', '\n', entry(UD, 'CA92.1', '\t\t', '\t', '\n') + entry(BOOT, '35F9.1', '\t\t', '\t', '\n')));
  const summaryFile = path.join(tree({}), 'summary.md');
  // GitHub runs composite bash steps with -e -o pipefail.
  const act = (env) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', actionScript()], {
    encoding: 'utf8',
    env: { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, NO_COLOR: '1', GITHUB_ACTION_PATH: ROOT, GITHUB_STEP_SUMMARY: summaryFile,
      RNPMC_PATH: failing, RNPMC_MANIFEST: '', RNPMC_STRICT: 'false', RNPMC_SUMMARY: 'true', RNPMC_ARGS: '', ...env },
  });
  const fail = act({});
  assert.equal(fail.status, 1, fail.stderr);
  assert.match(fail.stdout, /MISSING/);
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /^## Privacy manifest check\n\n\*\*Failed\*\* — 2 missing/);

  fs.writeFileSync(summaryFile, '');
  const pass = act({ RNPMC_PATH: passing, RNPMC_SUMMARY: 'false' });
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(fs.readFileSync(summaryFile, 'utf8'), '');

  assert.equal(act({ RNPMC_PATH: passing, RNPMC_STRICT: 'true' }).status, 1);
  assert.equal(act({ RNPMC_MANIFEST: manifestPath(passing) }).status, 0);
  assert.equal(act({ RNPMC_ARGS: '--bogus' }).status, 2);
  // --json in args: the step prints JSON, the summary is still Markdown.
  fs.writeFileSync(summaryFile, '');
  const json = act({ RNPMC_ARGS: '--json --no-pods' });
  assert.equal(JSON.parse(json.stdout).summary.missing, 2);
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /^## Privacy manifest check/);

  const before = read(failing);
  const write = act({ RNPMC_ARGS: '--verbose --write' });
  assert.equal(write.status, 2);
  assert.match(write.stderr, /--write is not allowed in the action/);
  assert.equal(read(failing), before);
  // A value that looks like shell is only ever an argument.
  const marker = path.join(path.dirname(summaryFile), 'pwned');
  act({ RNPMC_PATH: `$(touch ${marker})`, RNPMC_MANIFEST: `"; touch ${marker}; "` });
  assert.equal(fs.existsSync(marker), false);
});

// --- 4. Packaging ---------------------------------------------------------------------

test('package: ./package.json is exported, the version has a CHANGELOG entry, CI runs Node 24', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./package.json'], './package.json');
  assert.equal(pkg.exports['.'].default, './src/index.js');
  assert.match(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), new RegExp(`^## ${pkg.version.replace(/\./g, '\\.')}$`, 'm'));
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const matrix = /node: \[([^\]]+)\]/.exec(ci)[1].split(',').map((s) => Number(s.trim()));
  for (const v of [18, 20, 22, 24]) assert.ok(matrix.includes(v), `Node ${v}`);
  const api = await import('../src/index.js');
  for (const name of ['markdownReport', 'writeMissingCategories', 'addEntriesToManifest']) assert.equal(typeof api[name], 'function', name);
  const dts = fs.readFileSync(path.join(ROOT, 'src', 'index.d.ts'), 'utf8');
  for (const name of ['markdownReport', 'writeMissingCategories', 'addEntriesToManifest']) assert.match(dts, new RegExp(`export function ${name}\\(`));
});

test('docs: README and --help describe --markdown, --write and the action', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const help = run('--help').stdout;
  for (const flag of ['--markdown', '--write']) { assert.ok(readme.includes(`\`${flag}\``), flag); assert.ok(help.includes(flag), flag); }
  assert.match(readme, /uses: hanif-2000\/rn-privacy-manifest-check@main/);
  assert.match(readme, /Review the reason codes/);
  assert.match(help, /REVIEW THE REASON CODES/);
  assert.doesNotMatch(fs.readFileSync(BIN, 'utf8').replace(/\/\/.*$/gm, ''), /process\.exit\(/);
});
