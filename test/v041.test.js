// Regression test for 0.4.1: nothing read in one scan is reused by the next.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkPrivacyManifest } from '../src/index.js';

const UD = 'NSPrivacyAccessedAPICategoryUserDefaults';
const MANIFEST = (entries) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>NSPrivacyAccessedAPITypes</key><array>${entries}</array></dict></plist>\n`;
const DECLARES_UD = MANIFEST(`<dict><key>NSPrivacyAccessedAPIType</key><string>${UD}</string><key>NSPrivacyAccessedAPITypeReasons</key><array><string>CA92.1</string></array></dict>`);
const status = (root) => checkPrivacyManifest(root).categories.find((c) => c.category === UD).status;

test('a second check of the same folder sees a podspec that changed in between', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rnpm41-')));
  const write = (rel, text) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write('ios/MyApp/AppDelegate.swift', 'import UIKit\n');
  write('ios/MyApp/PrivacyInfo.xcprivacy', MANIFEST(''));
  write('node_modules/rn-a/package.json', JSON.stringify({ name: 'rn-a', version: '1.0.0' }));
  write('node_modules/rn-a/ios/A.m', 'void x(void){ [NSUserDefaults standardUserDefaults]; }\n');
  write('node_modules/rn-a/ios/PrivacyInfo.xcprivacy', DECLARES_UD);
  const spec = (lines) => `Pod::Spec.new do |s|\n  s.name = "rn-a"\n  s.source_files = "ios/**/*.{h,m}"\n${lines}end\n`;

  // The package has a manifest, but its podspec does not bundle it.
  write('node_modules/rn-a/rn-a.podspec', spec(''));
  assert.equal(status(root), 'package-manifest');

  // The podspec now bundles the manifest: the same process must see it.
  write('node_modules/rn-a/rn-a.podspec', spec("  s.resource_bundles = { 'rn_a_privacy' => 'ios/PrivacyInfo.xcprivacy' }\n"));
  assert.equal(status(root), 'covered-by-packages');

  // And back again.
  write('node_modules/rn-a/rn-a.podspec', spec(''));
  assert.equal(status(root), 'package-manifest');
});
