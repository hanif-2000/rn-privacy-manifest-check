// Regression tests for 0.3.6. Each builds a small project on disk, or scans a snippet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { checkPrivacyManifest, scanSource, parsePlist } from '../src/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'rn-privacy-manifest-check.js');
const P = 'NSPrivacyAccessedAPICategory';
const UD = `${P}UserDefaults`;
const USES_UD = 'void x(void){ [NSUserDefaults standardUserDefaults]; }\n';

function manifestXml(entries) {
  const dicts = entries.map(([type, reasons]) => `<dict><key>NSPrivacyAccessedAPIType</key><string>${type}</string>`
    + `<key>NSPrivacyAccessedAPITypeReasons</key><array>${reasons.map((r) => `<string>${r}</string>`).join('')}</array></dict>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>NSPrivacyAccessedAPITypes</key><array>${dicts}</array></dict></plist>\n`;
}

/** Write {relativePath: content} into a fresh temp dir. Content `{manifest: [...]}` writes a manifest. */
function tree(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rnpm36-')));
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof content === 'string' || Buffer.isBuffer(content) ? content : manifestXml(content.manifest));
  }
  return root;
}
const pkgJson = (name) => JSON.stringify({ name, version: '1.0.0' });
const cat = (r, key = UD) => r.categories.find((c) => c.category === key);
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } });
const symbols = (src, file) => scanSource(src, file ? { file } : undefined).map((h) => h.symbol);

const DECLARES_UD = { manifest: [[UD, ['CA92.1']]] };
const APP = { 'ios/MyApp/AppDelegate.swift': 'import UIKit\n', 'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] } };
const lockFile = (pods, external) => `PODS:\n${pods.map((p) => `  - ${p} (1.0.0)\n`).join('')}\nEXTERNAL SOURCES:\n${
  Object.entries(external).map(([pod, p]) => `  ${pod}:\n    :path: "${p}"\n`).join('')}\nCOCOAPODS: 1.15.2\n`;
const podspec = (name, lines = []) => `Pod::Spec.new do |s|\n  s.name = "${name}"\n${lines.map((l) => `  ${l}\n`).join('')}end\n`;

// --- 1. The CLI never cuts its own output off ---------------------------------

test('cli: --json output larger than a pipe buffer arrives whole', () => {
  const root = tree({ ...APP, 'ios/MyApp/Big.m': '[NSUserDefaults standardUserDefaults];\n'.repeat(6000) });
  const r = run(root, '--json');
  assert.equal(r.status, 1);
  assert.ok(r.stdout.length > 200000, `only ${r.stdout.length} bytes arrived`);
  const json = JSON.parse(r.stdout);
  assert.equal(cat(json).usedBy[0].locations.length, 6000);
});

test('cli: the bin file never calls process.exit()', () => {
  // Exiting right after a write is what cut the output; the exit code is set instead.
  const code = fs.readFileSync(BIN, 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /process\.exit\(/);
  assert.equal(run('--version').status, 0);
  assert.equal(run('--bogus').status, 2);
  assert.equal(run(path.join(os.tmpdir(), 'rnpm36-does-not-exist')).status, 2);
});

// --- 2. Which podspec builds a file --------------------------------------------

/** The react-native layout: the root podspec builds React/** and bundles the manifest; other podspecs live in React/. */
const rnLayout = (extra = {}) => ({
  ...APP,
  'node_modules/rn-core/package.json': pkgJson('rn-core'),
  'node_modules/rn-core/rn-core.podspec': podspec('rn-core', [
    's.source_files = podspec_sources("React/**/*.{c,h,m,mm,S,cpp}", "React/**/*.h")',
    "s.resource_bundles = {'rn-core_privacy' => 'React/Resources/PrivacyInfo.xcprivacy'}",
  ]),
  'node_modules/rn-core/React/rn-fabric.podspec': podspec('rn-fabric', ['s.source_files = podspec_sources("Fabric/**/*.{c,h,m,mm,S,cpp}", "Fabric/**/*.{h}")']),
  'node_modules/rn-core/React/Base/RCTLoader.m': USES_UD,
  'node_modules/rn-core/React/Resources/PrivacyInfo.xcprivacy': DECLARES_UD,
  ...extra,
});
const RN_LOCK = lockFile(['rn-core', 'rn-fabric'], { 'rn-core': '../node_modules/rn-core', 'rn-fabric': '../node_modules/rn-core/React' });

test('package manifest: the podspec whose source_files cover the file decides, not a nearer sibling (Podfile.lock)', () => {
  const r = checkPrivacyManifest(tree(rnLayout({ 'ios/Podfile.lock': RN_LOCK })));
  assert.equal(cat(r).status, 'covered-by-packages');
  assert.equal(cat(r).usedBy[0].coveredByOwnManifest, true);
  assert.deepEqual(cat(r).usedBy[0].manifestProblems, []);
  assert.equal(r.ok, true);
});

test('package manifest: the same layout without a Podfile.lock', () => {
  const r = checkPrivacyManifest(tree(rnLayout()));
  assert.equal(cat(r).status, 'covered-by-packages');
});

test('package manifest: a podspec in a sibling folder does not claim files outside it with "**/*"', () => {
  const r = checkPrivacyManifest(tree(rnLayout({
    'ios/Podfile.lock': lockFile(['rn-core', 'rn-fabric', 'rn-common'], {
      'rn-core': '../node_modules/rn-core', 'rn-fabric': '../node_modules/rn-core/React', 'rn-common': '../node_modules/rn-core/Common',
    }),
    'node_modules/rn-core/Common/rn-common.podspec': podspec('rn-common', ['s.source_files = "**/*.{h,m,cpp}"']),
    'node_modules/rn-core/Common/c.cpp': 'int x;\n',
  })));
  assert.equal(cat(r).status, 'covered-by-packages');
});

test('package manifest: a file built by two podspecs needs the manifest in both', () => {
  // React/CoreModules is built by its own podspec too, and that one bundles nothing.
  const r = checkPrivacyManifest(tree(rnLayout({
    'ios/Podfile.lock': lockFile(['rn-core', 'rn-fabric', 'rn-coremodules'], {
      'rn-core': '../node_modules/rn-core', 'rn-fabric': '../node_modules/rn-core/React', 'rn-coremodules': '../node_modules/rn-core/React/CoreModules',
    }),
    'node_modules/rn-core/React/Base/RCTLoader.m': 'int x;\n',
    'node_modules/rn-core/React/CoreModules/rn-coremodules.podspec': podspec('rn-coremodules', ['s.source_files = podspec_sources("**/*.{c,m,mm,cpp}", "**/*.h")']),
    'node_modules/rn-core/React/CoreModules/RCTDevSettings.mm': USES_UD,
  })));
  assert.equal(cat(r).status, 'package-manifest');
  assert.match(cat(r).usedBy[0].manifestProblems.join('\n'), /rn-coremodules\.podspec/);
  assert.doesNotMatch(cat(r).usedBy[0].manifestProblems.join('\n'), /rn-core\.podspec/);
});

test('package manifest: a nearer podspec whose source_files cannot be read is not assumed away', () => {
  // The podspec in React/ builds its sources from a Ruby variable: it may build this file.
  const r = checkPrivacyManifest(tree(rnLayout({
    'ios/Podfile.lock': RN_LOCK,
    'node_modules/rn-core/React/rn-fabric.podspec': podspec('rn-fabric', ['sources = Dir.glob(File.join(__dir__, "**", "*.m"))', 's.source_files = sources']),
  })));
  assert.equal(cat(r).status, 'package-manifest');
  assert.match(cat(r).usedBy[0].manifestProblems.join('\n'), /rn-fabric\.podspec/);
});

test('package manifest: with a Podfile.lock, a podspec that is not installed does not count', () => {
  // rn-core-legacy.podspec also matches the file and bundles nothing, but the lock file does not list it.
  const files = rnLayout({
    'ios/Podfile.lock': RN_LOCK,
    'node_modules/rn-core/rn-core-legacy.podspec': podspec('rn-core-legacy', ['s.source_files = "React/**/*.{h,m}"']),
  });
  assert.equal(cat(checkPrivacyManifest(tree(files))).status, 'covered-by-packages');
  // Without the lock file nothing says which one is used: the stricter answer.
  delete files['ios/Podfile.lock'];
  assert.equal(cat(checkPrivacyManifest(tree(files))).status, 'package-manifest');
});

test('package manifest: a podspec two folders down does not lend its resources to the root podspec', () => {
  // No Podfile.lock. The root podspec (no readable source_files) is the nearest one for x.m and
  // bundles nothing; only the podspec in sub/ lists the manifest.
  const r = checkPrivacyManifest(tree({
    ...APP,
    'node_modules/rn-a/package.json': pkgJson('rn-a'),
    'node_modules/rn-a/rn-a.podspec': 'Pod::Spec.new\n',
    'node_modules/rn-a/x.m': USES_UD,
    'node_modules/rn-a/PrivacyInfo.xcprivacy': DECLARES_UD,
    'node_modules/rn-a/sub/rn-b.podspec': podspec('rn-b', ["s.resource_bundles = {'b_privacy' => '../PrivacyInfo.xcprivacy'}"]),
  }));
  assert.equal(cat(r).status, 'package-manifest');
  assert.match(cat(r).usedBy[0].manifestProblems.join('\n'), /rn-a\.podspec/);
});

// --- 3. CRLF sources ------------------------------------------------------------

test('scanner: preprocessor directives are recognised in CRLF files', () => {
  assert.deepEqual(symbols('#if TARGET_OS_OSX\r\n[NSUserDefaults standardUserDefaults];\r\n#endif\r\n'), []);
  assert.deepEqual(symbols('#if 0\r\nstat(p, &s);\r\n#endif\r\n'), []);
  assert.deepEqual(symbols('#ifdef __ANDROID__\r\nint r = stat(p, &s);\r\n#else\r\nint r = fstat(fd, &s);\r\n#endif\r\n'), ['fstat()']);
  // Unknown conditions are still scanned, with the right line numbers.
  assert.deepEqual(scanSource('#if DEBUG\r\nint r = stat(p, &s);\r\n#endif\r\n'), [{ category: `${P}FileTimestamp`, symbol: 'stat()', line: 2 }]);
});

// --- 4. Is the manifest in the app target? ---------------------------------------

/** A project.pbxproj in Xcode's own layout. `refs`: [{id, path, group}] manifests that are in a resources phase. */
function pbxproj({ groups, refs }) {
  const build = refs.map((r) => `\t\t${r.id}B /* PrivacyInfo.xcprivacy in Resources */ = {isa = PBXBuildFile; fileRef = ${r.id}F /* PrivacyInfo.xcprivacy */; };\n`).join('');
  const files = refs.map((r) => `\t\t${r.id}F /* PrivacyInfo.xcprivacy */ = {isa = PBXFileReference; lastKnownFileType = text.xml; ${r.name ? `name = ${r.name}; ` : ''}path = ${r.path}; sourceTree = "<group>"; };\n`).join('');
  const grp = groups.map((g) => `\t\t${g.id} /* ${g.label} */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n${
    g.children.map((c) => `\t\t\t\t${c} /* x */,\n`).join('')}\t\t\t);\n\t\t\t${g.path ? `path = ${g.path}` : `name = ${g.label}`};\n\t\t\tsourceTree = "<group>";\n\t\t};\n`).join('');
  return `// !$*UTF8*$!\n{\n\tobjects = {\n${build}${files}${grp}`
    + '\t\tAAAA00000000000000000001 /* Resources */ = {\n\t\t\tisa = PBXResourcesBuildPhase;\n\t\t\tfiles = (\n\t\t\t);\n\t\t};\n'
    + '\t\tAAAA00000000000000000002 /* MyApp */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tname = MyApp;\n\t\t\tproductType = "com.apple.product-type.application";\n\t\t};\n'
    + '\t\tAAAA00000000000000000003 /* Share */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tname = Share;\n\t\t\tproductType = "com.apple.product-type.app-extension";\n\t\t};\n'
    + '\t};\n}\n';
}
const TWO_TARGETS = {
  'ios/MyApp/AppDelegate.m': USES_UD,
  'ios/MyApp/PrivacyInfo.xcprivacy': DECLARES_UD,
  'ios/Share/ShareViewController.m': 'int x;\n',
  'ios/Share/PrivacyInfo.xcprivacy': DECLARES_UD,
};

test('xcode: an extension\'s PrivacyInfo.xcprivacy in a build phase does not count for the app\'s', () => {
  const r = checkPrivacyManifest(tree({
    ...TWO_TARGETS,
    'ios/MyApp.xcodeproj/project.pbxproj': pbxproj({
      refs: [{ id: 'BBBB0000000000000000000', path: 'PrivacyInfo.xcprivacy' }],
      groups: [
        { id: 'CCCC00000000000000000001', label: 'Share', path: 'Share', children: ['BBBB0000000000000000000F'] },
        { id: 'CCCC00000000000000000000', label: 'Main', children: ['CCCC00000000000000000001'] },
      ],
    }),
  }));
  assert.match(r.manifest, /ios[\\/]MyApp[\\/]PrivacyInfo\.xcprivacy$/);
  assert.equal(r.manifestNotInTarget, true);
  assert.equal(r.ok, false);
});

test('xcode: the app manifest is found through its groups, whichever way the path is stored', () => {
  // (a) group with a path, file path relative to it; (b) the React Native template: a group with only a name, file path from ios/.
  for (const [ref, group] of [
    [{ path: 'PrivacyInfo.xcprivacy' }, { label: 'MyApp', path: 'MyApp' }],
    [{ name: 'PrivacyInfo.xcprivacy', path: 'MyApp/PrivacyInfo.xcprivacy' }, { label: 'MyApp' }],
  ]) {
    const r = checkPrivacyManifest(tree({
      ...TWO_TARGETS,
      'ios/MyApp.xcodeproj/project.pbxproj': pbxproj({
        refs: [{ id: 'BBBB0000000000000000000', path: 'PrivacyInfo.xcprivacy' }, { id: 'DDDD0000000000000000000', ...ref }],
        groups: [
          { id: 'CCCC00000000000000000001', label: 'Share', path: 'Share', children: ['BBBB0000000000000000000F'] },
          { id: 'CCCC00000000000000000002', ...group, children: ['DDDD0000000000000000000F'] },
          { id: 'CCCC00000000000000000000', label: 'Main', children: ['CCCC00000000000000000001', 'CCCC00000000000000000002'] },
        ],
      }),
    }));
    assert.equal(r.manifestNotInTarget, false, JSON.stringify(ref));
    assert.equal(r.ok, true);
  }
});

test('xcode: a file reference that is in no group still falls back to the path it stores', () => {
  const r = checkPrivacyManifest(tree({
    ...TWO_TARGETS,
    'ios/MyApp.xcodeproj/project.pbxproj': pbxproj({ refs: [{ id: 'DDDD0000000000000000000', path: 'MyApp/PrivacyInfo.xcprivacy' }], groups: [] }),
  }));
  assert.equal(r.manifestNotInTarget, false);
});

// --- 5. Comments and strings, per language ----------------------------------------

test('scanner: Swift block comments nest; C block comments do not', () => {
  assert.deepEqual(symbols('/* outer /* inner */ UserDefaults.standard.set(1, forKey: k) */\nlet x = 1\n', 'A.swift'), []);
  assert.deepEqual(symbols('/*\n /* inner */\n let d = UserDefaults.standard\n*/\nlet t = ProcessInfo.processInfo.systemUptime\n', 'A.swift'), ['ProcessInfo.systemUptime']);
  // In C the first */ ends the comment, so what follows is code.
  assert.deepEqual(symbols('/* a /* b */ [NSUserDefaults standardUserDefaults]; /* c */\n', 'A.m'), ['UserDefaults']);
});

test('scanner: a file with a nested Swift comment is scanned as Swift inside a project', () => {
  const r = checkPrivacyManifest(tree({ ...APP, 'ios/MyApp/Old.swift': '/* was: /* v1 */ UserDefaults.standard.set(1, forKey: "k") */\nlet x = 1\n' }));
  assert.equal(cat(r), undefined);
});

test('scanner: \\( in a C or Objective-C string is not Swift interpolation', () => {
  const src = 'NSString *re = @"\\("; [NSUserDefaults standardUserDefaults]; NSString *b = @"x";\n';
  assert.deepEqual(symbols(src, 'A.m'), ['UserDefaults']);
  assert.deepEqual(symbols(src, 'A.mm'), ['UserDefaults']);
  assert.deepEqual(symbols('const char *re = "\\("; int r = stat(p, &s); const char *b = "x";\n', 'a.c'), ['stat()']);
  // Swift interpolation is still code.
  assert.deepEqual(symbols('let s = "\\(UserDefaults.standard.integer(forKey: k))"\n', 'A.swift'), ['UserDefaults']);
});

test('scanner: C++ raw strings are blanked, on one line or many', () => {
  for (const file of ['a.cpp', 'a.cc', 'a.mm', 'a.h', 'a.hpp']) {
    assert.deepEqual(symbols('const char* js = R"(\nvar d = NSUserDefaults;\nstat("a", b);\n)";\nint r = fstat(fd, &s);\n', file), ['fstat()'], file);
    assert.deepEqual(symbols('auto s = R"({"k": "NSUserDefaults"})"; mach_absolute_time();\n', file), ['mach_absolute_time()'], file);
    assert.deepEqual(symbols('auto s = u8R"js(a )" NSUserDefaults "( b)js"; int x;\n', file), [], file);
  }
  // An identifier that merely ends in R is not a raw-string prefix.
  assert.deepEqual(symbols('NSString *s = FOUR"(x"; [NSUserDefaults standardUserDefaults];\n', 'a.mm'), ['UserDefaults']);
  // Line numbers after a multi-line raw string are kept.
  assert.equal(scanSource('auto s = R"(\n\n)";\nstat(p, &s);\n', { file: 'a.cpp' })[0].line, 4);
});

test('scanner: macro names that are also Object.prototype members are just unknown macros', () => {
  assert.deepEqual(symbols('#ifndef toString\nint r = stat(p, &s);\n#endif\n'), ['stat()']);
  assert.deepEqual(symbols('#if !constructor\nint r = stat(p, &s);\n#endif\n'), ['stat()']);
  assert.deepEqual(symbols('#ifndef valueOf\n#define valueOf 1\n[NSUserDefaults standardUserDefaults];\n#endif\n'), ['UserDefaults']);
  assert.deepEqual(symbols('#if !defined(hasOwnProperty)\nint r = lstat(p, &s);\n#endif\n'), ['lstat()']);
});

// --- 6. C function definitions -------------------------------------------------------

test('scanner: a qualified or pointer-returning definition of stat() is not a call; real calls still are', () => {
  for (const src of [
    'int FileSystem::stat(const std::string& path) {',
    'bool a::b::FileUtil::lstat(const char *p, struct stat *out) const {',
    'char *stat(const char *p);',
    'static const char **statfs(const char *p);',
  ]) assert.deepEqual(symbols(src), [], src);
  for (const [src, symbol] of [
    ['int rc = ::stat(path, &st);', 'stat()'],
    ['return ::stat(path, &st);', 'stat()'],
    ['if (stat(p, &s) == 0) {', 'stat()'],
    ['if (ok && stat(p, &s) == 0) {', 'stat()'],
    ['if (ok && ::fstat(fd, &s) == 0) {', 'fstat()'],
    ['else rc = fstat(fd, &st);', 'fstat()'],
    ['x = cond ? 0 : ::lstat(p, &s);', 'lstat()'],
    ['case 1: ::statfs(p, &buf); break;', 'statfs()'],
  ]) assert.deepEqual(symbols(src), [symbol], src);
});

// --- 7. --manifest and unreadable manifests ---------------------------------------------

test('cli: --manifest pointing at a folder is a usage error (exit 2)', () => {
  const root = tree({ ...APP, 'ios/MyApp/Use.m': USES_UD });
  const r = run(root, '--manifest', path.join(root, 'ios'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /folder/);
  assert.equal(r.stdout, '');
  assert.throws(() => checkPrivacyManifest(root, { manifest: path.join(root, 'ios') }), /folder/);
});

test('manifest: a binary plist gets a clear message and no raw bytes', () => {
  const binary = Buffer.concat([Buffer.from('bplist00'), Buffer.from([0xd1, 0x01, 0x02, 0x5f, 0x10, 0x19]), Buffer.from('NSPrivacyAccessedAPITypes'), Buffer.from([0xa0, 0x08, 0x0b, 0x00, 0x1b])]);
  const root = tree({ 'ios/MyApp/AppDelegate.m': USES_UD, 'ios/MyApp/PrivacyInfo.xcprivacy': binary });
  const r = checkPrivacyManifest(root);
  assert.match(r.manifestError, /binary plist/);
  assert.match(r.manifestError, /plutil -convert xml1/);
  assert.match(r.manifestError, /^[\x20-\x7e\u2014]+$/); // printable only
  assert.equal(r.ok, false);
  const cli = run(root);
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /binary plist/);
  assert.throws(() => parsePlist('bplist00\u0001\u0002'), /binary plist/);
  // Any other non-text input: the message stays printable.
  assert.throws(() => parsePlist('\u0001\u0002junk\u0007'), (err) => /^[\x20-\x7e]+$/.test(err.message));
});

// --- 8. Naming a linked workspace package ----------------------------------------------

test('Podfile.lock: a workspace package linked into node_modules, with its podspec in ios/, keeps its npm name', (t) => {
  const root = tree({
    'packages/my-mod/package.json': JSON.stringify({ name: 'my-mod', version: '2.0.0' }),
    'packages/my-mod/ios/MyMod.podspec': 'Pod::Spec.new\n',
    'packages/my-mod/ios/M.swift': 'let d = UserDefaults.standard\n',
    'app/ios/MyApp/AppDelegate.swift': 'import UIKit\n',
    'app/ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] },
    'app/ios/Podfile.lock': lockFile(['MyMod'], { MyMod: '../node_modules/my-mod/ios' }),
  });
  fs.mkdirSync(path.join(root, 'app', 'node_modules'));
  try { fs.symlinkSync(path.join(root, 'packages', 'my-mod'), path.join(root, 'app', 'node_modules', 'my-mod'), 'dir'); } catch { t.skip('symlinks are not available here'); return; }
  const r = checkPrivacyManifest(path.join(root, 'app'));
  assert.equal(cat(r).usedBy[0].package, 'my-mod@2.0.0');
  assert.equal(cat(r).usedBy[0].kind, 'npm');
  assert.equal(r.notScanned.length, 0);
});

test('Podfile.lock: a local pod inside the project is still a local pod, not the app\'s own package', () => {
  const r = checkPrivacyManifest(tree({
    ...APP,
    'package.json': pkgJson('my-app'),
    'modules/Local/Local.podspec': 'Pod::Spec.new\n',
    'modules/Local/L.m': USES_UD,
    'ios/Podfile.lock': lockFile(['Local'], { Local: '../modules/Local' }),
  }));
  assert.equal(cat(r).usedBy[0].package, 'Local (local pod)');
  assert.equal(cat(r).usedBy[0].kind, 'pod');
});

// --- 9. App extensions and the app manifest ------------------------------------------------

const EXT_INFO = '<plist version="1.0"><dict><key>NSExtension</key><dict/></dict></plist>';
const extProject = (extra = {}) => ({
  'ios/MyApp/AppDelegate.swift': 'import UIKit\n',
  'ios/MyApp/PrivacyInfo.xcprivacy': DECLARES_UD,
  'ios/Share/Info.plist': EXT_INFO,
  'ios/Share/ShareViewController.swift': 'let d = UserDefaults(suiteName: "group.x")\n',
  ...extra,
});

test('extension: covered only by the app manifest → same result as before, plus a note', () => {
  const root = tree(extProject());
  const r = checkPrivacyManifest(root);
  assert.equal(cat(r).status, 'ok');
  assert.equal(r.ok, true);
  const ext = cat(r).usedBy.find((u) => u.kind === 'extension');
  assert.match(ext.note, /no PrivacyInfo\.xcprivacy of its own/);
  const cli = run(root);
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /DECLARED/);
  assert.match(cli.stdout, /note: this extension has no PrivacyInfo\.xcprivacy of its own/);
});

test('extension: a manifest of its own that does not declare the category is noted too', () => {
  const r = checkPrivacyManifest(tree(extProject({ 'ios/Share/PrivacyInfo.xcprivacy': { manifest: [] } })));
  assert.equal(cat(r).status, 'ok');
  assert.match(cat(r).usedBy.find((u) => u.kind === 'extension').note, /own PrivacyInfo\.xcprivacy does not cover/);
});

test('extension: no note when its own manifest covers it, for app code, or when the app manifest does not declare it', () => {
  const covered = checkPrivacyManifest(tree(extProject({ 'ios/Share/PrivacyInfo.xcprivacy': DECLARES_UD, 'ios/MyApp/Use.swift': 'let d = UserDefaults.standard\n' })));
  for (const u of cat(covered).usedBy) assert.equal('note' in u, false, u.package);
  const missing = checkPrivacyManifest(tree(extProject({ 'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] } })));
  assert.equal(cat(missing).status, 'missing');
  assert.equal('note' in cat(missing).usedBy[0], false);
});

// --- 10. --json with --snippet, paths, packaging -------------------------------------------

test('cli: --json --snippet adds the XML as "snippet"; --json alone has no such field', () => {
  const root = tree({ ...APP, 'ios/MyApp/Use.m': USES_UD });
  const withSnippet = JSON.parse(run(root, '--json', '--snippet').stdout);
  assert.match(withSnippet.snippet, new RegExp(`<string>${UD}</string>`));
  assert.equal(withSnippet.summary.missing, 1);
  assert.equal('snippet' in JSON.parse(run(root, '--json').stdout), false);
  // Nothing missing: an empty string.
  const clean = tree({ 'ios/MyApp/AppDelegate.m': USES_UD, 'ios/MyApp/PrivacyInfo.xcprivacy': DECLARES_UD });
  assert.equal(JSON.parse(run(clean, '--json', '--snippet').stdout).snippet, '');
});

test('result: usage locations use / separators', () => {
  const r = checkPrivacyManifest(tree({ ...APP, 'ios/MyApp/Sub/Use.m': USES_UD }));
  assert.equal(cat(r).usedBy[0].locations[0].file, 'ios/MyApp/Sub/Use.m');
});

test('package: CHANGELOG.md is published and has an entry for this version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('CHANGELOG.md'));
  assert.match(fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'), new RegExp(`^## ${pkg.version.replace(/\./g, '\\.')}$`, 'm'));
});
