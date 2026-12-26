# Changelog

## 0.4.1

### Fixed

- **A second check in the same process could use podspec data from the first one.** What the scanner read from podspecs was kept by file path for the life of the process. Calling `checkPrivacyManifest()` again after a podspec or `Podfile.lock` changed (a watch script, a test, the browser version of this tool) gave the old answer for packages. Each scan now reads the files again. The command-line tool runs one scan per process and was not affected.

## 0.4.0

### Added

- **`--write`** adds the missing categories to your app's `PrivacyInfo.xcprivacy`, with the same entries `--snippet` prints. It only adds: every other key, comment, the indentation and the line endings stay exactly as they were, and a second run changes nothing. Each category is written with the suggested reason code, so **review the reason codes** — the tool reminds you every time. It never creates a manifest, and writes nothing when the file is a binary plist, can't be parsed or has a layout it can't edit safely.
- **`--markdown`** prints the report as GitHub-flavoured Markdown: a one-line result and a table of categories with status, declared reasons and the packages that use them. With `--snippet` the XML goes in a fenced block. It can't be combined with `--json` (exit `2`).
- **GitHub Action.** `uses: hanif-2000/rn-privacy-manifest-check@main` runs the check and adds the Markdown report to the job summary. Inputs: `path`, `manifest`, `strict`, `summary`, `args`. See the README.
- From code: `markdownReport(result)`, `writeMissingCategories(result)` and `addEntriesToManifest(xml, entries)`, with types.
- `package.json` can be imported (`rn-privacy-manifest-check/package.json`).

### Changed

- CI also runs on Node 24.

## 0.3.6

### Fixed

- **`--json` output was cut off at 64 KB when piped** (`--json | jq`, CI capture) on macOS. The CLI now lets Node finish writing before it exits. Exit codes are unchanged.
- **A package manifest was reported as "not bundled" when another podspec sat nearer to the source file than the one that builds it.** This hit `react-native` itself: `React-Core.podspec` (in the package root) bundles `React/Resources/PrivacyInfo.xcprivacy`, but files in `React/Base` were matched to the podspecs inside `React/`. The podspec is now picked by its `source_files` patterns; the nearest-folder rule is only the fallback. If several podspecs build the same file, each of them has to bundle the manifest.
- **Files with Windows (CRLF) line endings ignored `#if` / `#ifdef`**, so code inside `#if 0`, `#if TARGET_OS_OSX` or `#ifdef __ANDROID__` was reported as used.
- **"Is the manifest in the app?"** passed when only another target's `PrivacyInfo.xcprivacy` (for example an extension's) was in a build phase. The file reference is now followed through its Xcode groups and compared with the app manifest's real path.
- Swift nested block comments (`/* /* */ still a comment */`) are handled; code after the inner `*/` is no longer scanned.
- `\(` inside a C / Objective-C string is no longer treated as Swift string interpolation (it could hide an API use later on the same line).
- C++ raw strings (`R"delim( … )delim"`) are blanked like other strings, including multi-line ones.
- `#ifndef toString`, `#if !constructor` and similar names no longer make the scanner skip the code inside.
- `stat()` and the other C functions: a definition with a pointer return type (`char *stat(…)`) or a qualified name (`int FileSystem::stat(…) {`) is no longer reported as a call. `::stat(path, &st)` and `fs::stat(…)` calls still are.
- `--manifest <folder>` is a usage error (exit `2`) instead of "could not parse" (exit `1`).
- A binary plist manifest gets a clear message (`binary plist: convert it with plutil -convert xml1 …`) instead of raw bytes in the terminal. It still fails the check.
- A workspace package linked into `node_modules` whose podspec is in `ios/` is reported under its npm name, not as "(local pod)".
- File paths in `locations` use `/` on Windows too, as the types say.

### Added

- **Note for app extensions.** When the app manifest declares a category and an extension that uses it has no manifest of its own (or one that doesn't cover it), the report says so, and the JSON entry gets a `note`. The result and exit code are unchanged.
- `--json --snippet` adds the XML as `snippet` in the JSON (before, `--snippet` was silently ignored with `--json`).
- `scanSource(text, { file })` and `stripComments(src, { file })` take an optional file name, so a snippet is read as the right language.
- `CHANGELOG.md` is now included in the published package.

### Docs

- README: what happens with app extensions, which podspec counts as "the one that builds the code", and the limits of C function and Swift `case` matching now match what the tool does.

## 0.3.5

### Docs

- README links to the step-by-step guide on lightcode.in. No code changes.

## 0.3.4

### Docs

- README links to lightcode.in and hanif-2000.github.io now carry `utm_source=npm` tags, so visits that come from the README can be counted. No code changes.

## 0.3.3

### Docs

- README links to the [browser version](https://lightcode.in/tools/privacy-manifest-check), which runs this package's own scan with nothing uploaded. No code changes.

## 0.3.2

### Docs

- npm homepage now points to the package's card on [hanif-2000.github.io/open-source](https://hanif-2000.github.io/open-source/).
- More search keywords.
- README links to the other packages by the same author. No code changes.

## 0.3.1

### Added — TypeScript types for the programmatic API
- `src/index.d.ts` types every export: `checkPrivacyManifest` (options and the full result: `categories`, `usedBy`, `locations`, `notScanned`, `summary`, …), `CATEGORIES`, `parsePlist`, `declaredApis`, `scanSource` and `stripComments`.
- `package.json` points `types` and the `exports` `types` condition at it. No change to the CLI or to results.

## 0.3.0

Fixes for false passes and false failures found in an audit of 0.2.1, and a new `--strict` flag.

### False passes fixed
- **`stat()`-family calls in Swift were missed** (regression in 0.2.0): `if stat(…)`, `guard lstat(…)`, `while fstat(…)`, `Darwin.stat(…)`, a call after an argument label (`result: stat(…)`), after an ALL_CAPS macro, or with `(` on the next line. Declarations, member calls and the Swift `stat()` struct initialiser are still not flagged.
- **Podspecs:** a commented-out `# s.resource_bundles = { … }` line no longer counts as bundling the manifest, and the name of a resource bundle is no longer treated as a file pattern.
- **Incomplete scans are reported.** Pods in `Podfile.lock` that could not be scanned — `ios/Pods` missing, a pod not in `ios/Pods`, a `:path` that doesn't exist — are listed in a warning. `--strict` exits 1 for these, and when no native package was scanned at all.
- A pod whose podspec takes `source_files` from outside its folder (`"../cpp/**/*.{h,cpp}"`) now has those folders scanned too.
- **App manifest:** a `PrivacyInfo.xcprivacy` inside an `.xcframework`, `.framework`, `.bundle` or local pod under `ios/` is never picked as the app's. Extensions are also recognised by any `*Info.plist` with `NSExtension`. A manifest that is in `ios/` but in no target of `project.pbxproj` now fails (Xcode would not bundle it). `app.json` is no longer used when `ios/` holds a native project without a manifest.
- Code in app folders named `docs`, `vendor`, `example`, `test` or ending in `Tests` (below the top level), and in any folder of a pod in `ios/Pods`, is now scanned. See the README for the exact skip lists.
- A plist whose top level is not a dictionary is an error, not an empty manifest.
- `attrs[@"NSFileModificationDate"]` (the key as a string), `mach_absolute_time` used as a function pointer, and code inside raw-string interpolation (`#"\#(…)"#`) are detected.

### False failures fixed
- Swift member chains continued on a new line (`asset⏎ .creationDate`) and patterns (`case .modificationDate:`) are no longer read as `FileAttributeKey`.
- A local pod kept inside `ios/` is scanned once, as the pod, so its bundled manifest covers it.
- App extensions are scanned separately and checked against their own manifest; their usage is no longer charged to the main app.
- `%w[…]` word lists and `s.resource_bundles['name'] = […]` in a podspec are understood.
- A `Podfile.lock` with CRLF line endings and unquoted `:path` values is read.
- Code the preprocessor drops in an iOS build (`#if 0`, `#if os(macOS)`, `#if TARGET_OS_OSX`, `#ifdef __ANDROID__`, …) is not scanned. `let systemUptime = …` (a local name) is not flagged.

### CLI and messages
- New `--strict` option.
- `--manifest` without a file (or `--manifest=`) is a usage error (exit 2) instead of being ignored.
- A `--manifest` file that can't be parsed exits 1 with the parse error, like an auto-detected one (it exited 2). A file that doesn't exist still exits 2.
- A manifest with the wrong shape (`NSPrivacyAccessedAPITypes` that is not an array of dictionaries), in a file or in `app.json`, is reported in plain words instead of a JavaScript error.
- A package manifest that can't be parsed is named under `PKG MFST` instead of being ignored.
- A warning names the other candidates when more than one `PrivacyInfo.xcprivacy` could be the app's.

### JSON / API
- New fields: `manifestNotInTarget`, `notScanned` (`[{pod, reason, path?}]`), `complete`, `strict`, `summary.podsNotScanned`. `usedBy[].kind` can be `extension`.
- `checkPrivacyManifest(dir, { strict: true })` makes `ok` false for an incomplete scan.
- `declaredApis()` throws on a wrongly shaped manifest instead of returning an empty map.

### Behaviour changes to be aware of
- File and line counts can go down: code in non-iOS `#if` branches is no longer reported.
- `summary.packagesScanned` does not count app extensions.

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
