# Changelog

## 0.2.1

- npm homepage and README now link to [LightCode](https://lightcode.in). No code changes.
- Tests: app-manifest path checks compare with `/`, so they pass on Windows too (the tool itself already picked the right file there).

## 0.2.0

Fixes for false passes (the tool said OK when usage was not covered) and false failures.

### Finds more of the native code that ships in your app
- Reads `ios/Podfile.lock` (`EXTERNAL SOURCES` with `:path`) to find the pods CocoaPods links, so Expo modules (podspec in `ios/`), nested packages and monorepo paths are scanned. Packages CocoaPods doesn't link are no longer scanned.
- Without a `Podfile.lock`: finds a `.podspec` up to two folders inside a package, and walks nested `node_modules` and pnpm's `.pnpm` store (symlinks resolved, cycles safe).
- Scans your app's own code in `ios/` (skips `Pods`, `build`, `DerivedData`, `*Tests`). It is reported as `your app (ios/)`.
- Skips `windows/`, `macos/`, `visionos/` and `tvos/` folders, which aren't compiled into the iOS app.

### Package manifests must be bundled to count
- A package's `PrivacyInfo.xcprivacy` now covers its usage only when the podspec that builds that code lists it under `resources` / `resource_bundles` and its reason codes are valid.
- New failing status `PKG MFST` (`package-manifest` in JSON) explains which manifest isn't bundled or has invalid codes. `--snippet` includes these categories.

### Finding the app manifest
- Looks for `PrivacyInfo.xcprivacy` anywhere under `ios/` (including `ios/PrivacyInfo.xcprivacy` and nested folders). Prefers the application target from `project.pbxproj`, then the folder with an `AppDelegate`. App extension manifests (pbxproj extension targets, or `NSExtension` in `Info.plist`) are never picked, and are listed as ignored.
- `app.config.js` / `.ts` / `.cjs` / `.mjs` are not executed. The report says "found app.config.js, cannot evaluate statically — pass --manifest or check the generated ios/ manifest" instead of "none found". When `app.json` is used and a dynamic config also exists, a note says it wasn't evaluated.
- A manifest that can't be parsed is reported with the parse error and exits 1, instead of being treated as empty. `CDATA` sections and numeric character references are read.

### Scanner
- Comment stripping understands Swift multi-line (`"""`) and raw (`#"…"#`) strings, string interpolation and C character literals. String contents are ignored.
- Detects Swift implicit-member forms such as `getAttribute(.modificationDate, atPath:)` and `attributes[.systemFreeSize]`.
- No longer flags member calls (`fs->stat(`, `obj.stat(`) or declarations such as `virtual void stat(jsi::Runtime &rt, …)` in generated TurboModule specs.
- The `fileModificationDate` symbol is labelled `fileModificationDate` (it was labelled `UIDocument.fileModificationDate`).

### Output
- Warns loudly when 0 native packages were scanned.
- JSON adds `discovery`, `warnings`, `manifestError`, `summary.packageManifest` and per-package `manifestProblems`. `summary.packagesScanned` now counts every native package/pod scanned, not only those with usage.

## 0.1.0

First release.
