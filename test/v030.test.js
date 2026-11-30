// Regression tests for 0.3.0. Each builds a small project on disk, or scans a snippet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { checkPrivacyManifest, scanSource } from '../src/index.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'rn-privacy-manifest-check.js');
const P = 'NSPrivacyAccessedAPICategory';
const UD = `${P}UserDefaults`;
const TS = `${P}FileTimestamp`;
const USES_UD = 'void x(void){ [NSUserDefaults standardUserDefaults]; }\n';

function manifestXml(entries) {
  const dicts = entries.map(([type, reasons]) => `<dict><key>NSPrivacyAccessedAPIType</key><string>${type}</string>`
    + `<key>NSPrivacyAccessedAPITypeReasons</key><array>${reasons.map((r) => `<string>${r}</string>`).join('')}</array></dict>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>NSPrivacyAccessedAPITypes</key><array>${dicts}</array></dict></plist>\n`;
}

/** Write {relativePath: content} into a fresh temp dir. Content `{manifest: [...]}` writes a manifest. */
function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rnpm3-'));
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof content === 'string' ? content : manifestXml(content.manifest));
  }
  return root;
}
const pkgJson = (name) => JSON.stringify({ name, version: '1.0.0' });
const cat = (r, key = UD) => r.categories.find((c) => c.category === key);
const cats = (r) => r.categories.map((c) => c.category.replace(P, '')).sort();
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
const symbols = (src) => scanSource(src).map((h) => h.symbol);
const posix = (p) => p.split(path.sep).join('/');

const APP = { 'ios/MyApp/AppDelegate.swift': 'import UIKit\n', 'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] } };
/** An npm package `name` with a root podspec and one source file. */
const pkg = (name, files, podspec = 'Pod::Spec.new\n') => ({
  [`node_modules/${name}/package.json`]: pkgJson(name),
  [`node_modules/${name}/${name}.podspec`]: podspec,
  ...Object.fromEntries(Object.entries(files).map(([f, c]) => [`node_modules/${name}/${f}`, c])),
});
const lockFile = (pods, external) => `PODS:\n${pods.map((p) => `  - ${p} (1.0.0)\n`).join('')}\nEXTERNAL SOURCES:\n${
  Object.entries(external).map(([pod, p]) => `  ${pod}:\n    :path: ${p}\n`).join('')}\nCOCOAPODS: 1.15.2\n`;

// --- 1. C function calls ------------------------------------------------------

test('scanner: stat-family calls after a Swift keyword, label, macro or module prefix are found', () => {
  for (const [src, symbol] of [
    ['if stat(p, &st) != 0 { return false }', 'stat()'],
    ['guard lstat(p, &st) == 0 else { return false }', 'lstat()'],
    ['while fstat(fd, &st) != 0 { }', 'fstat()'],
    ['if statvfs(p, &vfs) == 0 { }', 'statvfs()'],
    ['for x in list where stat(x, &st) == 0 { }', 'stat()'],
    ['let r = Darwin.stat(p, &st)', 'stat()'],
    ['let r = Foundation.statfs(p, &fs)', 'statfs()'],
    ['check(result: stat(p, &st))', 'stat()'],
    ['r = c ? y: stat(p, &st);', 'stat()'],
    ['if (not stat(p, &st)) {}', 'stat()'],
    ['RETRY_EINTR stat(p, &st);', 'stat()'],
    ['int r = stat\n    (p, &st);', 'stat()'],
    // 0.1.0 found these too
    ['int r = stat(p, &st);', 'stat()'],
    ['return ::fstat(fd, &st);', 'fstat()'],
    ['if (stat(p, &st) == 0) {}', 'stat()'],
    ['else stat(p, &st);', 'stat()'],
  ]) assert.deepEqual(symbols(src), [symbol], src);
});

test('scanner: declarations, member calls and the Swift stat() struct initialiser are not calls', () => {
  for (const src of [
    'int stat(const char *, struct stat *);',
    'virtual void stat(jsi::Runtime &rt, jsi::String path) = 0;',
    'func stat(_ path: String) -> Bool { true }',
    'fs->stat(path);',
    'manager.stat(path)',
    'var st = stat()',
    'var buf = Darwin.statfs()',
    'struct stat st;',
  ]) assert.deepEqual(symbols(src), [], src);
});

// --- 2. podspec parsing -------------------------------------------------------

const withPkgManifest = (podspec, manifestPath = 'ios/PrivacyInfo.xcprivacy', source = 'ios/I.m') => tree({
  ...APP,
  ...pkg('rn-i', { [source]: USES_UD, [manifestPath]: { manifest: [[UD, ['CA92.1']]] } }, podspec),
});
const spec = (body) => `Pod::Spec.new do |s|\n  s.name = "rn-i"\n  s.source_files = "ios/**/*.{h,m}"\n${body}\nend\n`;

test('a commented-out resource_bundles line does not bundle the manifest', () => {
  for (const line of [
    "  # s.resource_bundles = { 'rn_i_privacy' => ['ios/PrivacyInfo.xcprivacy'] }",
    "  #s.resources = ['ios/PrivacyInfo.xcprivacy']",
    "  s.license = 'MIT' # s.resource_bundles = { 'x' => ['ios/PrivacyInfo.xcprivacy'] }",
  ]) {
    const r = checkPrivacyManifest(withPkgManifest(spec(line)));
    assert.equal(cat(r).status, 'package-manifest', line);
    assert.equal(r.ok, false, line);
  }
  // …and a real line next to a comment still counts.
  const ok = checkPrivacyManifest(withPkgManifest(spec("  s.resource_bundles = { 'rn_i_privacy' => ['ios/PrivacyInfo.xcprivacy'] } # privacy manifest")));
  assert.equal(cat(ok).status, 'covered-by-packages');
});

test('the name of a resource bundle is not a file pattern', () => {
  for (const line of ['  s.resource_bundles = { "RNI" => ["Assets/*.png"] }', '  s.resource_bundles = { "RNI": ["Assets/*.png"] }']) {
    const root = withPkgManifest(`Pod::Spec.new do |s|\n  s.source_files = "RNI/**/*.{h,m}"\n${line}\nend\n`, 'RNI/PrivacyInfo.xcprivacy', 'RNI/I.m');
    assert.equal(cat(checkPrivacyManifest(root)).status, 'package-manifest', line);
  }
});

test('%w[…] word lists and resource_bundles[\'name\'] = […] bundle the manifest', () => {
  for (const line of [
    '  s.resources = %w[ios/Assets.xcassets ios/PrivacyInfo.xcprivacy]',
    '  s.resources = %w(ios/PrivacyInfo.xcprivacy)',
    "  s.resource_bundles['rn_i_privacy'] = ['ios/PrivacyInfo.xcprivacy']",
    "  s.resource_bundles = { 'rn_i_privacy' => %w[ios/PrivacyInfo.xcprivacy] }",
    "  s.resources = 'ios/Assets/*.png',\n    'ios/PrivacyInfo.xcprivacy'",
  ]) assert.equal(cat(checkPrivacyManifest(withPkgManifest(spec(line)))).status, 'covered-by-packages', line);
});

// --- 3. incomplete scans ------------------------------------------------------

test('Podfile.lock pods that were not scanned are reported; --strict fails on them', () => {
  const root = tree({
    ...APP,
    ...pkg('rn-e', { 'ios/E.m': 'int e(void){ return 1; }\n' }),
    'ios/Podfile.lock': lockFile(['FirebaseCore', 'GoogleUtilities/Logger', 'rn-e', 'rn-gone'], { 'rn-e': '"../node_modules/rn-e"', 'rn-gone': '"../node_modules/rn-gone"' }),
  });
  const r = checkPrivacyManifest(root);
  assert.equal(r.complete, false);
  assert.deepEqual(r.notScanned.map((n) => `${n.pod}:${n.reason}`).sort(), ['FirebaseCore:no-pods-folder', 'GoogleUtilities:no-pods-folder', 'rn-gone:path-missing']);
  assert.equal(r.summary.podsNotScanned, 3);
  assert.ok(r.warnings.some((w) => /ios\/Pods not found — 2 pod\(s\).*FirebaseCore, GoogleUtilities.*pod install/.test(w)), r.warnings.join('\n'));
  assert.ok(r.warnings.some((w) => /rn-gone at \.\.\/node_modules\/rn-gone, which does not exist/.test(w)));
  assert.equal(r.ok, true); // not a failure without --strict
  assert.equal(checkPrivacyManifest(root, { strict: true }).ok, false);

  assert.equal(run(root).status, 0);
  const strict = run(root, '--strict');
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /--strict: the scan is incomplete/);

  // With ios/Pods present, only the pod that is missing from it is reported.
  fs.mkdirSync(path.join(root, 'ios', 'Pods', 'FirebaseCore'), { recursive: true });
  assert.deepEqual(checkPrivacyManifest(root).notScanned.map((n) => `${n.pod}:${n.reason}`).sort(), ['GoogleUtilities:not-in-pods', 'rn-gone:path-missing']);
});

test('a complete scan passes --strict; a scan of nothing does not', () => {
  const full = tree({
    ...APP,
    ...pkg('rn-e', { 'ios/E.m': 'int e(void){ return 1; }\n' }),
    'ios/Podfile.lock': lockFile(['FirebaseCore', 'rn-e'], { 'rn-e': '"../node_modules/rn-e"' }),
    'ios/Pods/FirebaseCore/Sources/F.m': 'int f(void){ return 1; }\n',
  });
  assert.equal(checkPrivacyManifest(full).complete, true);
  assert.equal(run(full, '--strict').status, 0);

  const nothing = tree({ 'ios/MyApp/AppDelegate.swift': 'import UIKit\n' });
  assert.equal(run(nothing).status, 0);
  assert.equal(run(nothing, '--strict').status, 1);
});

test('a Podfile.lock with CRLF line endings is read (unquoted :path)', () => {
  const root = tree({
    ...APP,
    ...pkg('rn-n', { 'ios/N.m': USES_UD }),
    'ios/Podfile.lock': lockFile(['rn-n'], { 'rn-n': '../node_modules/rn-n' }).replace(/\n/g, '\r\n'),
  });
  const r = checkPrivacyManifest(root);
  assert.equal(cat(r)?.status, 'missing');
  assert.equal(r.summary.packagesScanned, 1);
  assert.deepEqual(r.notScanned, []);
});

// --- 4. sources outside the podspec folder ------------------------------------

test('sources a podspec pulls from outside its folder (../cpp) are scanned', () => {
  const root = tree({
    ...APP,
    'node_modules/rn-i/package.json': pkgJson('rn-i'),
    'node_modules/rn-i/ios/rn-i.podspec': 'Pod::Spec.new do |s|\n  s.name = "rn-i"\n  s.source_files = "**/*.{h,mm}", "../cpp/**/*.{h,cpp}"\nend\n',
    'node_modules/rn-i/ios/I.mm': 'int i(void){ return 1; }\n',
    'node_modules/rn-i/cpp/core.cpp': 'bool ex(const char* p){ struct stat st; return stat(p, &st) == 0; }\n',
    'node_modules/rn-i/cpp/notes.swift': 'let d = UserDefaults.standard\n', // not matched by the pattern
    'node_modules/rn-i/other/x.cpp': 'void o(){ mach_absolute_time(); }\n', // not listed at all
    'ios/Podfile.lock': lockFile(['rn-i'], { 'rn-i': '"../node_modules/rn-i/ios"' }),
  });
  const r = checkPrivacyManifest(root);
  assert.deepEqual(cats(r), ['FileTimestamp']);
  assert.equal(posix(cat(r, TS).usedBy[0].locations[0].file), 'node_modules/rn-i/cpp/core.cpp');
});

// --- 5. app manifest selection ------------------------------------------------

test("a framework's, a local pod's or an oddly named extension's manifest is never the app's", () => {
  const sdk = { manifest: [[UD, ['CA92.1']]] };
  for (const [label, files] of Object.entries({
    xcframework: { 'ios/Frameworks/Sdk.xcframework/ios-arm64/Sdk.framework/PrivacyInfo.xcprivacy': sdk },
    bundle: { 'ios/MyApp/Sdk.bundle/PrivacyInfo.xcprivacy': sdk },
    'local pod': { 'ios/LocalPods/Foo/Foo.podspec': 'Pod::Spec.new\n', 'ios/LocalPods/Foo/PrivacyInfo.xcprivacy': sdk },
    'extension (Share-Info.plist)': { 'ios/Share/Share-Info.plist': '<plist><dict><key>NSExtension</key><dict/></dict></plist>', 'ios/Share/PrivacyInfo.xcprivacy': sdk },
  })) {
    const r = checkPrivacyManifest(tree({ 'ios/MyApp/AppDelegate.swift': 'import UIKit\n', ...pkg('rn-x', { 'ios/X.m': USES_UD }), ...files }));
    assert.equal(r.manifest, null, label);
    assert.equal(cat(r).status, 'missing', label);
  }
});

test('a second candidate manifest is named in a warning', () => {
  const r = checkPrivacyManifest(tree({
    ...pkg('rn-x', { 'ios/X.m': USES_UD }),
    'ios/MyApp/AppDelegate.swift': 'import UIKit\n',
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [[UD, ['CA92.1']]] },
    'ios/MyAppDev/PrivacyInfo.xcprivacy': { manifest: [] },
  }));
  assert.match(posix(r.manifest), /ios\/MyApp\/PrivacyInfo/);
  assert.ok(r.warnings.some((w) => /more than one PrivacyInfo\.xcprivacy.*MyAppDev.*--manifest/.test(posix(w))), r.warnings.join('\n'));
});

const pbxproj = ({ member, synced = false }) => `// !$*UTF8*$!
{
	objects = {
		AAA1 /* Images.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = AAA2 /* Images.xcassets */; };
${member ? '\t\tDDD1 /* PrivacyInfo.xcprivacy in Resources */ = {isa = PBXBuildFile; fileRef = DDD2 /* PrivacyInfo.xcprivacy */; };\n' : ''}		AAA2 /* Images.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; name = Images.xcassets; path = MyApp/Images.xcassets; sourceTree = "<group>"; };
		DDD2 /* PrivacyInfo.xcprivacy */ = {isa = PBXFileReference; fileEncoding = 4; lastKnownFileType = text.plist.xml; name = PrivacyInfo.xcprivacy; path = MyApp/PrivacyInfo.xcprivacy; sourceTree = "<group>"; };
${synced ? '\t\tEEE1 /* MyApp */ = {isa = PBXFileSystemSynchronizedRootGroup; path = MyApp; sourceTree = "<group>"; };\n' : ''}		BBB1 /* MyApp */ = {
			isa = PBXNativeTarget;
			name = MyApp;
			productType = "com.apple.product-type.application";
		};
		CCC1 /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			files = (
				AAA1 /* Images.xcassets in Resources */,
${member ? '\t\t\t\tDDD1 /* PrivacyInfo.xcprivacy in Resources */,\n' : ''}			);
		};
	};
}
`;

test('a manifest that is in ios/ but in no Xcode target fails', () => {
  const project = (pbx) => tree({
    ...pkg('rn-q', { 'ios/Q.m': USES_UD }),
    'ios/MyApp/AppDelegate.swift': 'import UIKit\n',
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [[UD, ['CA92.1']]] },
    'ios/MyApp.xcodeproj/project.pbxproj': pbx,
  });
  const out = project(pbxproj({ member: false }));
  const r = checkPrivacyManifest(out);
  assert.equal(r.manifestNotInTarget, true);
  assert.equal(r.ok, false);
  const cli = run(out);
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /not in any target of the Xcode project/);

  const member = checkPrivacyManifest(project(pbxproj({ member: true })));
  assert.equal(member.manifestNotInTarget, false);
  assert.equal(member.ok, true);
  // Xcode 16 synchronized folders bundle files without listing them: can't tell, so no failure.
  const synced = checkPrivacyManifest(project(pbxproj({ member: false, synced: true })));
  assert.equal(synced.manifestNotInTarget, false);
  assert.equal(synced.ok, true);
});

test('app.json is not trusted when the native ios/ project has no manifest', () => {
  const appJson = JSON.stringify({ expo: { ios: { privacyManifests: { NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: UD, NSPrivacyAccessedAPITypeReasons: ['CA92.1'] }] } } } });
  const bare = checkPrivacyManifest(tree({ 'app.json': appJson, 'ios/MyApp/AppDelegate.swift': 'import UIKit\n', ...pkg('rn-m', { 'ios/M.m': USES_UD }) }));
  assert.equal(bare.manifest, null);
  assert.equal(cat(bare).status, 'missing');
  assert.ok(bare.warnings.some((w) => /app\.json declares ios\.privacyManifests, but the native project in ios\/ has no PrivacyInfo\.xcprivacy/.test(w)));
  // No ios/ at all (managed workflow): app.json is the manifest.
  const managed = checkPrivacyManifest(tree({ 'app.json': appJson, ...pkg('rn-m', { 'ios/M.m': USES_UD }) }));
  assert.match(managed.manifest, /app\.json/);
  assert.equal(cat(managed).status, 'ok');
});

// --- 6. what is scanned -------------------------------------------------------

test('app and pod code in folders named docs, vendor, build or *Tests is scanned', () => {
  const r = checkPrivacyManifest(tree({
    ...APP,
    ...pkg('rn-j', { 'ios/J.m': 'int j(void){ return 1; }\n' }),
    'ios/MyApp/Features/ABTests/Flags.swift': 'let a = UserDefaults.standard.bool(forKey: "x")\n',
    'ios/MyApp/docs/Docs.swift': 'let up = ProcessInfo.processInfo.systemUptime\n',
    'ios/vendor/Disk.m': 'void v(void){ id k = NSURLVolumeAvailableCapacityKey; }\n',
    'ios/Pods/SomePod/Sources/build/Kb.m': 'void k(void){ [UITextInputMode activeInputModes]; }\n',
    // Still not scanned: test targets, build output, Bundler's gems.
    'ios/MyAppTests/T.m': 'void t(void){ struct stat st; stat("/", &st); }\n',
    'ios/build/Gen.m': 'void g(void){ struct stat st; stat("/", &st); }\n',
    'ios/vendor/bundle/ruby/gem/ext/g.c': 'void r(void){ struct stat st; stat("/", &st); }\n',
  }));
  assert.deepEqual(cats(r), ['ActiveKeyboards', 'DiskSpace', 'SystemBootTime', 'UserDefaults']);
});

test('package folders: tests and examples are skipped at any depth; docs/build only at the top', () => {
  const r = checkPrivacyManifest(tree({
    ...APP,
    ...pkg('rn-s', {
      'ios/S.m': 'int s(void){ return 1; }\n',
      'ios/Tests/T.swift': 'let d = UserDefaults.standard\n',
      'example/ios/E.m': USES_UD,
      'docs/snippet.m': USES_UD,
      'build/Gen.m': USES_UD,
      'ios/Sources/docs/Real.m': 'void k(void){ [UITextInputMode activeInputModes]; }\n',
    }),
  }));
  assert.deepEqual(cats(r), ['ActiveKeyboards']);
});

test('a local pod kept inside ios/ is scanned once, as the pod', () => {
  const r = checkPrivacyManifest(tree({
    ...APP,
    'ios/LocalPods/Foo/Foo.podspec': "Pod::Spec.new do |s|\n  s.name = \"Foo\"\n  s.source_files = \"*.m\"\n  s.resource_bundles = { 'Foo_privacy' => ['PrivacyInfo.xcprivacy'] }\nend\n",
    'ios/LocalPods/Foo/Foo.m': USES_UD,
    'ios/LocalPods/Foo/PrivacyInfo.xcprivacy': { manifest: [[UD, ['CA92.1']]] },
    'ios/Podfile.lock': lockFile(['Foo'], { Foo: 'LocalPods/Foo' }),
  }));
  assert.deepEqual(cat(r).usedBy.map((u) => u.package), ['Foo (local pod)']);
  assert.equal(cat(r).status, 'covered-by-packages');
  assert.equal(r.ok, true);
});

test('an app extension is checked against its own manifest, not charged to the app', () => {
  const ext = (manifest) => tree({
    ...APP,
    ...pkg('rn-h', { 'ios/H.m': 'int h(void){ return 1; }\n' }),
    'ios/ShareExt/Info.plist': '<plist><dict><key>NSExtension</key><dict/></dict></plist>',
    'ios/ShareExt/Share.swift': 'let d = UserDefaults(suiteName: "group.x")\n',
    ...(manifest ? { 'ios/ShareExt/PrivacyInfo.xcprivacy': { manifest } } : {}),
  });
  const covered = checkPrivacyManifest(ext([[UD, ['1C8F.1']]]));
  assert.equal(cat(covered).status, 'covered-by-packages');
  assert.deepEqual(cat(covered).usedBy.map((u) => [u.package, u.kind, u.coveredByOwnManifest]), [['app extension ShareExt (ios/ShareExt)', 'extension', true]]);
  assert.equal(covered.ok, true);
  assert.equal(covered.summary.packagesScanned, 1); // the extension is not a package

  assert.equal(cat(checkPrivacyManifest(ext(null))).status, 'missing');
  assert.equal(cat(checkPrivacyManifest(ext([[UD, ['C617.1']]]))).status, 'package-manifest'); // wrong code for the category
});

// --- 7. Swift implicit members --------------------------------------------------

test('scanner: a leading-dot member chain or a case pattern is not a FileAttributeKey', () => {
  for (const src of [
    'return asset\n    .creationDate',
    'let d = item\n  .modificationDate',
    'switch key {\ncase .creationDate: break\ncase .modificationDate: break\n}',
    'let size = font\n  .systemSize',
  ]) assert.deepEqual(symbols(src), [], src);
  for (const [src, symbol] of [
    ['let d = attrs[.creationDate] as? Date', 'FileAttributeKey.creationDate'],
    ['try fm.setAttributes([.modificationDate: date], ofItemAtPath: p)', 'FileAttributeKey.modificationDate'],
    ['try fm.setAttributes([.posixPermissions: 0o644, .creationDate: date], ofItemAtPath: p)', 'FileAttributeKey.creationDate'],
    ['let free = attrs[ .systemFreeSize ]', 'FileAttributeKey.systemFreeSize'],
    ['let v = value(for: FileAttributeKey.systemSize)', 'FileAttributeKey.systemSize'],
  ]) assert.deepEqual(symbols(src), [symbol], src);
});

// --- 8. CLI and manifest input ---------------------------------------------------

test('CLI: --manifest needs a value; an unparseable --manifest exits 1, a missing one exits 2', () => {
  const root = tree({ 'ios/MyApp/AppDelegate.swift': 'import UIKit\n', ...pkg('rn-d', { 'ios/D.m': USES_UD }), 'bad.xcprivacy': '<plist><dict><key>x</key>', 'good.xcprivacy': { manifest: [[UD, ['CA92.1']]] } });
  for (const args of [['--manifest'], ['--manifest='], ['--manifest', '--json']]) {
    const r = run(root, ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /--manifest needs a file/, args.join(' '));
  }
  const bad = run(root, '--manifest', path.join(root, 'bad.xcprivacy'));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /could not parse the manifest/);
  assert.equal(run(root, '--manifest', path.join(root, 'nope.xcprivacy')).status, 2);
  assert.equal(run(root, `--manifest=${path.join(root, 'good.xcprivacy')}`).status, 0);
});

test('a manifest with the wrong shape is a readable error, not a crash or an empty manifest', () => {
  const asObject = { NSPrivacyAccessedAPITypes: { NSPrivacyAccessedAPIType: UD } };
  const expo = tree({ 'app.json': JSON.stringify({ expo: { ios: { privacyManifests: asObject } } }), ...pkg('rn-f', { 'ios/F.m': USES_UD }) });
  const r = checkPrivacyManifest(expo);
  assert.match(r.manifestError, /NSPrivacyAccessedAPITypes must be an array of dictionaries/);
  assert.equal(r.ok, false);
  assert.equal(run(expo).status, 1);

  const xml = (body) => checkPrivacyManifest(tree({ 'ios/MyApp/AppDelegate.swift': '', 'ios/MyApp/PrivacyInfo.xcprivacy': `<plist version="1.0">${body}</plist>`, ...pkg('rn-f', { 'ios/F.m': 'int f(void){ return 1; }\n' }) }));
  const dict = xml(`<dict><key>NSPrivacyAccessedAPITypes</key><dict><key>NSPrivacyAccessedAPIType</key><string>${UD}</string></dict></dict>`);
  assert.match(dict.manifestError, /must be an array of dictionaries/);
  assert.doesNotMatch(dict.manifestError, /iterable/);
  const array = xml('<array><string>hello</string></array>');
  assert.match(array.manifestError, /top level of a privacy manifest must be a dictionary/);
  assert.equal(array.ok, false);
  const strings = xml('<dict><key>NSPrivacyAccessedAPITypes</key><array><string>x</string></array></dict>');
  assert.match(strings.manifestError, /every item in NSPrivacyAccessedAPITypes must be a dictionary/);
});

test("a package manifest that can't be parsed is named in the report", () => {
  const root = tree({
    ...APP,
    ...pkg('rn-o', { 'ios/O.m': USES_UD, 'ios/PrivacyInfo.xcprivacy': '<plist><dict><key>NSPrivacy' },
      "Pod::Spec.new do |s|\n  s.resource_bundles = { 'rn_o_privacy' => ['ios/PrivacyInfo.xcprivacy'] }\nend\n"),
  });
  const r = checkPrivacyManifest(root);
  assert.equal(cat(r).status, 'package-manifest');
  assert.match(posix(cat(r).usedBy[0].manifestProblems.join('\n')), /node_modules\/rn-o\/ios\/PrivacyInfo\.xcprivacy could not be parsed/);
});

// --- 9. scanner details ----------------------------------------------------------

test('scanner: string keys, function pointers and raw-string interpolation are uses', () => {
  assert.deepEqual(symbols('NSDate *d = attrs[@"NSFileModificationDate"];'), ['NSFileModificationDate']);
  assert.deepEqual(symbols('NSNumber *n = attrs[@"NSFileSystemFreeSize"];'), ['FileAttributeKey.systemFreeSize']);
  assert.deepEqual(symbols('clock_fn = mach_absolute_time;'), ['mach_absolute_time()']);
  assert.deepEqual(symbols('uint64_t t = mach_absolute_time();'), ['mach_absolute_time()']);
  assert.deepEqual(symbols('let s = #"v=\\#(UserDefaults.standard.bool(forKey: "x"))"#'), ['UserDefaults']);
  // A string that only mentions the name is still not a use.
  assert.deepEqual(symbols('NSLog(@"NSFileModificationDate is read below");'), []);
  assert.deepEqual(symbols('NSLog(@"NSUserDefaults is used");'), []);
  assert.deepEqual(symbols('let s = #"\\(UserDefaults.standard)"#'), []); // not interpolation in a raw string
});

test('scanner: systemUptime must be a property access or message send', () => {
  assert.deepEqual(symbols('let systemUptime = 3'), []);
  assert.deepEqual(symbols('func report(systemUptime: Double) {}'), []);
  for (const src of ['let t = ProcessInfo.processInfo.systemUptime', 'NSTimeInterval t = [[NSProcessInfo processInfo] systemUptime];', 'NSTimeInterval t = NSProcessInfo.processInfo.systemUptime;']) {
    assert.deepEqual(symbols(src), ['ProcessInfo.systemUptime'], src);
  }
});

test('scanner: code the preprocessor drops in an iOS build is not scanned', () => {
  const ud = 'let d = UserDefaults.standard';
  const none = (src) => assert.deepEqual(symbols(src), [], src);
  const some = (src) => assert.deepEqual(symbols(src), ['UserDefaults'], src);
  none(`#if 0\n${ud}\n#endif`);
  none(`#if os(macOS)\n${ud}\n#endif`);
  none(`#if os(macOS) || os(tvOS)\n${ud}\n#endif`);
  none(`#if !os(iOS)\n${ud}\n#endif`);
  none(`#if TARGET_OS_OSX\n${ud}\n#endif`);
  none(`#if !TARGET_OS_IPHONE\n${ud}\n#endif`);
  none(`#ifdef __ANDROID__\n${ud}\n#endif`);
  none(`#if os(iOS)\nlet x = 1\n#else\n${ud}\n#endif`);
  none(`#if os(macOS)\n#if DEBUG\n${ud}\n#endif\n#endif`);
  // Compiled for iOS, or unknown: scanned.
  some(`#if os(iOS)\n${ud}\n#endif`);
  some(`#if !os(tvOS)\n${ud}\n#else\nlet x = 1\n#endif`);
  some(`#if os(macOS)\nlet x = 1\n#else\n${ud}\n#endif`);
  some(`#if os(macOS)\nlet x = 1\n#elseif os(iOS)\n${ud}\n#endif`);
  some(`#if DEBUG\n${ud}\n#endif`);
  some(`#if canImport(UIKit)\n${ud}\n#else\nlet x = 1\n#endif`);
  some(`#ifndef __ANDROID__\n${ud}\n#endif`);
  some(`#if TARGET_OS_IOS || TARGET_OS_TV\n${ud}\n#endif`);
  some(`#if FOO > 3\n${ud}\n#endif`);
  some(`#if 0\nlet x = 1\n#endif\n${ud}`);
  // Line numbers are kept.
  assert.deepEqual(scanSource(`#if os(macOS)\nlet x = 1\n#endif\n${ud}`).map((h) => h.line), [4]);
});
