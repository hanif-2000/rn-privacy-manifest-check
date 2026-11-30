// Regression tests for 0.2.0. Each builds a small project on disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { checkPrivacyManifest, scanSource, parsePlist } from '../src/index.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'rn-privacy-manifest-check.js');
const UD = 'NSPrivacyAccessedAPICategoryUserDefaults';
const USES_UD = 'NSUserDefaults *d = [NSUserDefaults standardUserDefaults];';

function manifestXml(entries) {
  const dicts = entries.map(([type, reasons]) => `<dict><key>NSPrivacyAccessedAPIType</key><string>${type}</string>`
    + `<key>NSPrivacyAccessedAPITypeReasons</key><array>${reasons.map((r) => `<string>${r}</string>`).join('')}</array></dict>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>NSPrivacyAccessedAPITypes</key><array>${dicts}</array></dict></plist>\n`;
}

/** Write {relativePath: content} into a fresh temp dir. Content `{manifest: [...]}` writes a manifest. */
function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rnpm2-'));
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof content === 'string' ? content : manifestXml(content.manifest));
  }
  return root;
}
const pkgJson = (name) => JSON.stringify({ name, version: '1.0.0' });
const cat = (r, key = UD) => r.categories.find((c) => c.category === key);
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });

// --- 1. package discovery ---------------------------------------------------

test('Expo modules with the podspec in ios/ are scanned (no Podfile.lock)', () => {
  const root = tree({
    'node_modules/expo-thing/package.json': pkgJson('expo-thing'),
    'node_modules/expo-thing/ios/ExpoThing.podspec': 'Pod::Spec.new',
    'node_modules/expo-thing/ios/Thing.swift': 'let d = UserDefaults.standard',
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] },
  });
  const r = checkPrivacyManifest(root);
  assert.equal(cat(r).status, 'missing');
  assert.equal(cat(r).usedBy[0].package, 'expo-thing@1.0.0');
  assert.equal(r.ok, false);
});

test('Podfile.lock :path pods are scanned, including nested node_modules; unlinked packages are not', () => {
  const root = tree({
    'ios/Podfile.lock': `PODS:\n  - ExpoThing (1.0.0)\n\nEXTERNAL SOURCES:\n  boost:\n    :podspec: "../node_modules/react-native/third-party-podspecs/boost.podspec"\n`
      + `  ExpoThing:\n    :path: "../node_modules/expo-thing/ios"\n  ExpoKeepAwake:\n    :path: "../node_modules/expo/node_modules/expo-keep-awake/ios"\n\nSPEC CHECKSUMS:\n  ExpoThing: abc\n`,
    'node_modules/expo-thing/package.json': pkgJson('expo-thing'),
    'node_modules/expo-thing/ios/ExpoThing.podspec': 'Pod::Spec.new',
    'node_modules/expo-thing/ios/Thing.swift': 'let d = UserDefaults.standard',
    'node_modules/expo/node_modules/expo-keep-awake/package.json': pkgJson('expo-keep-awake'),
    'node_modules/expo/node_modules/expo-keep-awake/ios/ExpoKeepAwake.podspec': 'Pod::Spec.new',
    'node_modules/expo/node_modules/expo-keep-awake/ios/K.m': 'uint64_t t = mach_absolute_time();',
    'node_modules/not-linked/package.json': pkgJson('not-linked'),
    'node_modules/not-linked/not-linked.podspec': 'Pod::Spec.new',
    'node_modules/not-linked/ios/N.m': 'statfs("/", &s);',
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] },
  });
  const r = checkPrivacyManifest(root);
  assert.equal(r.discovery, 'Podfile.lock');
  assert.equal(cat(r).usedBy[0].package, 'expo-thing@1.0.0');
  assert.equal(cat(r, 'NSPrivacyAccessedAPICategorySystemBootTime').usedBy[0].package, 'expo-keep-awake@1.0.0');
  assert.equal(cat(r, 'NSPrivacyAccessedAPICategoryDiskSpace'), undefined, 'a package CocoaPods does not link is not scanned');
});

test('nested node_modules and the pnpm store are scanned; symlink cycles terminate', () => {
  const root = tree({
    'node_modules/rn-parent/package.json': pkgJson('rn-parent'),
    'node_modules/rn-parent/node_modules/rn-child/package.json': pkgJson('rn-child'),
    'node_modules/rn-parent/node_modules/rn-child/rn-child.podspec': 'Pod::Spec.new',
    'node_modules/rn-parent/node_modules/rn-child/ios/C.m': USES_UD,
    'node_modules/.pnpm/rn-deep@1.0.0/node_modules/rn-deep/package.json': pkgJson('rn-deep'),
    'node_modules/.pnpm/rn-deep@1.0.0/node_modules/rn-deep/rn-deep.podspec': 'Pod::Spec.new',
    'node_modules/.pnpm/rn-deep@1.0.0/node_modules/rn-deep/ios/T.m': 'uint64_t t = mach_absolute_time();',
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] },
  });
  // pnpm-style links, including one that points back up (a cycle).
  const deep = path.join(root, 'node_modules/.pnpm/rn-deep@1.0.0/node_modules/rn-deep');
  fs.symlinkSync(deep, path.join(root, 'node_modules/rn-deep'));
  fs.mkdirSync(path.join(deep, 'node_modules'));
  fs.symlinkSync(deep, path.join(deep, 'node_modules', 'rn-deep-self'));
  const r = checkPrivacyManifest(root);
  assert.equal(cat(r).usedBy[0].package, 'rn-child@1.0.0');
  const boot = cat(r, 'NSPrivacyAccessedAPICategorySystemBootTime');
  assert.equal(boot.usedBy.length, 1, 'the linked package is counted once');
  assert.equal(boot.usedBy[0].package, 'rn-deep@1.0.0');
});

// --- 2. app's own code ------------------------------------------------------

test("the app's own ios/ sources are scanned (Pods, build and test targets are not)", () => {
  const root = tree({
    'node_modules/.keep': '',
    'ios/MyApp/AppDelegate.swift': 'let d = UserDefaults.standard.string(forKey: "x")',
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] },
    'ios/MyAppTests/T.m': 'uint64_t t = mach_absolute_time();',
    'ios/build/Gen.m': 'statfs("/", &s);',
    'ios/DerivedData/Gen.m': 'statfs("/", &s);',
  });
  const r = checkPrivacyManifest(root);
  assert.equal(cat(r).status, 'missing');
  assert.equal(cat(r).usedBy[0].kind, 'app');
  assert.deepEqual(r.categories.map((c) => c.category), [UD]);
});

// --- 3. package manifest coverage --------------------------------------------

function pkgWithManifest({ podspec, reasons = ['C56D.1'], manifestPath = 'ios/PrivacyInfo.xcprivacy' }) {
  return tree({
    'node_modules/rn-i/package.json': pkgJson('rn-i'),
    'node_modules/rn-i/rn-i.podspec': podspec,
    'node_modules/rn-i/ios/I.m': USES_UD,
    [`node_modules/rn-i/${manifestPath}`]: { manifest: [[UD, reasons]] },
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] },
  });
}

test('a package manifest the podspec does not bundle does not cover usage (fails)', () => {
  const r = checkPrivacyManifest(pkgWithManifest({ podspec: "Pod::Spec.new do |s| s.source_files = 'ios/**/*.{h,m}' end" }));
  assert.equal(cat(r).status, 'package-manifest');
  assert.match(cat(r).usedBy[0].manifestProblems[0], /does not list that file/);
  assert.equal(r.ok, false);
});

test('a bundled package manifest with invalid reason codes does not cover usage (fails)', () => {
  const r = checkPrivacyManifest(pkgWithManifest({
    podspec: "Pod::Spec.new do |s|\n  s.resource_bundles = {'X' => 'ios/PrivacyInfo.xcprivacy'}\nend",
    reasons: ['BOGUS.1'],
  }));
  assert.equal(cat(r).status, 'package-manifest');
  assert.match(cat(r).usedBy[0].manifestProblems[0], /not valid for this category: BOGUS\.1/);
  assert.equal(r.ok, false);
});

test('bundled package manifests count: resource_bundles, resources, globs and .bundle folders', () => {
  const variants = [
    ["s.resource_bundles = { 'X' => ['ios/PrivacyInfo.xcprivacy'] }", 'ios/PrivacyInfo.xcprivacy'],
    ['s.resources = "ios/**/*.xcprivacy"', 'ios/Res/PrivacyInfo.xcprivacy'],
    ["s.resource_bundles = {\n  'X' => ['ios/*.{xcprivacy,png}']\n}", 'ios/PrivacyInfo.xcprivacy'],
    ["s.resource_bundles = { 'P' => ['ios/P.bundle'] }", 'ios/P.bundle/PrivacyInfo.xcprivacy'],
  ];
  for (const [line, manifestPath] of variants) {
    const r = checkPrivacyManifest(pkgWithManifest({ podspec: `Pod::Spec.new do |s|\n  ${line}\nend`, manifestPath }));
    assert.equal(cat(r).status, 'covered-by-packages', line);
    assert.equal(r.ok, true, line);
  }
});

// --- 4. dynamic Expo config ---------------------------------------------------

test('app.config.js is reported as not statically readable instead of "none found"', () => {
  const root = tree({
    'node_modules/rn-d/package.json': pkgJson('rn-d'),
    'node_modules/rn-d/rn-d.podspec': 'Pod::Spec.new',
    'node_modules/rn-d/ios/D.m': USES_UD,
    'app.config.js': "export default { expo: { ios: { privacyManifests: {} } } };",
  });
  const r = checkPrivacyManifest(root);
  assert.equal(r.manifest, null);
  assert.ok(r.warnings.some((w) => /found app\.config\.js, cannot evaluate statically/.test(w)));
  const out = run(root).stdout;
  assert.match(out, /found app\.config\.js, cannot evaluate statically — pass --manifest/);
});

test('app.json privacyManifests is still used when app.config.js also exists, with a note', () => {
  const root = tree({
    'node_modules/.keep': '',
    'app.json': JSON.stringify({ expo: { ios: { privacyManifests: { NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: UD, NSPrivacyAccessedAPITypeReasons: ['CA92.1'] }] } } } }),
    'app.config.ts': 'export default ({ config }) => config;',
  });
  const r = checkPrivacyManifest(root);
  assert.match(r.manifest, /app\.json/);
  assert.ok(r.warnings.some((w) => /app\.config\.ts can change this config/.test(w)));
});

// --- 5. app manifest discovery -----------------------------------------------

// Paths come back with the platform separator (\ on Windows); compare with /.
const posix = (p) => p.split(path.sep).join('/');

const RN_D = {
  'node_modules/rn-d/package.json': pkgJson('rn-d'),
  'node_modules/rn-d/rn-d.podspec': 'Pod::Spec.new',
  'node_modules/rn-d/ios/D.m': USES_UD,
};

test('finds ios/PrivacyInfo.xcprivacy and nested ios/<App>/<dir>/PrivacyInfo.xcprivacy', () => {
  for (const rel of ['ios/PrivacyInfo.xcprivacy', 'ios/MyApp/Supporting/PrivacyInfo.xcprivacy']) {
    const r = checkPrivacyManifest(tree({ ...RN_D, 'ios/MyApp/AppDelegate.swift': '', [rel]: { manifest: [[UD, ['CA92.1']]] } }));
    assert.ok(posix(r.manifest).endsWith(rel), rel);
    assert.equal(cat(r).status, 'ok', rel);
  }
});

test("never picks an app extension's manifest (Info.plist NSExtension)", () => {
  const r = checkPrivacyManifest(tree({
    ...RN_D,
    'ios/ImageNotification/Info.plist': '<plist><dict><key>NSExtension</key><dict/></dict></plist>',
    'ios/ImageNotification/PrivacyInfo.xcprivacy': { manifest: [] },
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [[UD, ['CA92.1']]] },
  }));
  assert.match(posix(r.manifest), /MyApp\/PrivacyInfo/);
  assert.equal(cat(r).status, 'ok');
  assert.ok(r.warnings.some((w) => /ignored .*ImageNotification/.test(w)));
});

test('prefers the application target named in project.pbxproj', () => {
  const pbx = `/* Begin PBXNativeTarget section */
\t\tAAA /* Widget */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tname = Widget;
\t\t\tproductType = "com.apple.product-type.app-extension";
\t\t};
\t\tBBB /* RealApp */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tname = RealApp;
\t\t\tproductType = "com.apple.product-type.application";
\t\t};
/* End PBXNativeTarget section */`;
  const r = checkPrivacyManifest(tree({
    ...RN_D,
    'ios/RealApp.xcodeproj/project.pbxproj': pbx,
    'ios/Aaa/PrivacyInfo.xcprivacy': { manifest: [] },
    'ios/Widget/PrivacyInfo.xcprivacy': { manifest: [] },
    'ios/RealApp/PrivacyInfo.xcprivacy': { manifest: [[UD, ['CA92.1']]] },
  }));
  assert.match(posix(r.manifest), /RealApp\/PrivacyInfo/);
});

// --- 6. other platforms --------------------------------------------------------

test('windows/, macos/, visionos/ and tvos/ sources are not scanned', () => {
  const r = checkPrivacyManifest(tree({
    'node_modules/rn-g/package.json': pkgJson('rn-g'),
    'node_modules/rn-g/rn-g.podspec': 'Pod::Spec.new',
    'node_modules/rn-g/ios/G.m': 'void f(){}',
    'node_modules/rn-g/windows/RNG/Fs.cpp': 'struct stat st; if (stat(path, &st) == 0) {}',
    'node_modules/rn-g/macos/T.m': 'uint64_t t = mach_absolute_time();',
    'node_modules/rn-g/visionos/V.swift': 'let d = UserDefaults.standard',
    'node_modules/rn-g/tvos/V.m': 'statfs("/", &s);',
    'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] },
  }));
  assert.deepEqual(r.categories, []);
  assert.equal(r.ok, true);
});

// --- 7. scanner, parser and warnings --------------------------------------------

const symbols = (src) => scanSource(src).map((h) => h.symbol);

test('scanner: Swift multi-line strings with /* do not hide the code after them', () => {
  assert.deepEqual(symbols('let help = """\n  Matches Documents/*.json\n  """\nlet d = UserDefaults.standard'), ['UserDefaults']);
});

test('scanner: char literals, string contents and member calls', () => {
  assert.deepEqual(symbols("if (c == '\"') { n++; } // NSUserDefaults in a comment"), []);
  assert.deepEqual(symbols('NSLog(@"stat(%s) NSUserDefaults", p);'), []);
  assert.deepEqual(symbols('auto r = fs->stat(path); auto q = obj.stat(p);'), []);
  assert.deepEqual(symbols('if (::stat(path, &st) == 0) {}'), ['stat()']);
  assert.deepEqual(symbols('return stat(path, &st);'), ['stat()']);
  assert.deepEqual(symbols('  virtual void stat(jsi::Runtime &rt, jsi::String target) = 0;'), [], 'codegen method declaration');
  assert.deepEqual(symbols('    jsi::Value lstat(jsi::Runtime &rt) override {'), []);
  assert.deepEqual(symbols('let s = "\\(UserDefaults.standard.integer(forKey: "n"))"'), ['UserDefaults'], 'interpolation is code');
  assert.deepEqual(symbols('let s = #"raw "UserDefaults" string"#; let t = 1'), []);
});

test('scanner: FileAttributeKey passed as an argument (implicit member)', () => {
  assert.deepEqual(symbols('let m: Date = try getAttribute(.modificationDate, atPath: url.path)'), ['FileAttributeKey.modificationDate']);
  assert.deepEqual(symbols('let c = attrs[.creationDate]'), ['FileAttributeKey.creationDate']);
  assert.deepEqual(symbols('let f = attributes[.systemFreeSize] as? Int64'), ['FileAttributeKey.systemFreeSize']);
  assert.deepEqual(symbols('let d = asset.creationDate; let e = x?.modificationDate; let k = \\PHAsset.creationDate'), []);
});

test('plist: CDATA is read; malformed manifests are reported, not treated as empty', () => {
  const cdata = parsePlist(manifestXml([[UD, ['CA92.1']]]).replace('<string>CA92.1</string>', '<string><![CDATA[CA92.1]]></string>'));
  assert.deepEqual(cdata.NSPrivacyAccessedAPITypes[0].NSPrivacyAccessedAPITypeReasons, ['CA92.1']);

  const root = tree({ ...RN_D, 'ios/MyApp/PrivacyInfo.xcprivacy': manifestXml([[UD, ['CA92.1']]]).replace('</array></dict></plist>', '</array></plist>') });
  const r = checkPrivacyManifest(root);
  assert.ok(r.manifestError);
  assert.equal(r.ok, false);
  const out = run(root);
  assert.equal(out.status, 1);
  assert.match(out.stdout, /could not parse the manifest/);
});

test('warns loudly when no native packages were scanned', () => {
  const root = tree({ 'node_modules/.keep': '', 'ios/MyApp/PrivacyInfo.xcprivacy': { manifest: [] } });
  const r = checkPrivacyManifest(root);
  assert.equal(r.summary.packagesScanned, 0);
  assert.ok(r.warnings.some((w) => /0 native packages were scanned/.test(w)));
  assert.match(run(root).stdout, /! 0 native packages were scanned/);
});
