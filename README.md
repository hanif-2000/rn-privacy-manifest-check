# rn-privacy-manifest-check
---

> ### 💼 Built by Hanif Mohammad — React Native & full-stack developer
> **Top Rated Plus on Upwork · 100% Job Success.** Need a React Native / Expo app built, fixed, or shipped reliably?
>
> **[→ Hire me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**  ·  **[→ Portfolio](https://hanif-2000.github.io?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check)**  ·  **[→ LightCode](https://lightcode.in?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check)**
>
> **🛠 Fix it for me:** got the App Store privacy manifest email? I'll fix your `PrivacyInfo.xcprivacy` at a fixed price (from $99), usually within 48 hours. **[Message me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**.
>
> Found this tool useful? Please **⭐ the repo** or **[sponsor on GitHub ❤](https://github.com/sponsors/hanif-2000)** — it keeps these tools maintained.

---

Find which React Native packages use Apple's **required reason APIs** — and check that your app's `PrivacyInfo.xcprivacy` declares them, **before** App Store Connect emails you about it.

```bash
npx rn-privacy-manifest-check
```

**No terminal handy?** Drop your project folder into the **[browser version at lightcode.in/tools/privacy-manifest-check](https://lightcode.in/tools/privacy-manifest-check?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check)** — the same scan, run on your computer with nothing uploaded. It can also read Apple's ITMS-91053 email and write the fixed `PrivacyInfo.xcprivacy` for you.

**Want the full walkthrough?** Read the guide: [ITMS-91053 in a React Native app: find which package needs a privacy manifest reason, then fix it](https://lightcode.in/blog/react-native-privacy-manifest-itms-91053?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check).

- Scans the native iOS code CocoaPods actually links (from `ios/Podfile.lock`), plus `ios/Pods` and **your app's own code in `ios/`** (app extensions are checked against their own manifest). Without a `Podfile.lock` it scans every npm package with a `.podspec` (including Expo modules, whose podspec lives in `ios/`), nested `node_modules` and the pnpm store
- Warns when pods listed in `Podfile.lock` could not be scanned (no `ios/Pods`, a `:path` that doesn't exist); `--strict` turns that into a failure
- Detects all five categories Apple lists: file timestamp, system boot time, disk space, active keyboards and user defaults
- Tells you **which package** uses each API (and, with `--verbose`, the exact file and line)
- Checks your manifest: missing categories, **reason codes that aren't valid for the category**, unknown category names, manifests that can't be parsed, and a manifest that sits in `ios/` but isn't in any target of the Xcode project
- Recognises packages that ship their own privacy manifest, and only counts it when the package's podspec actually bundles it (`resources` / `resource_bundles`) with valid reason codes
- Supports bare React Native (finds the main app target's `PrivacyInfo.xcprivacy`, skipping app extensions) and Expo (`ios.privacyManifests` in `app.json`)
- `--snippet` prints the XML to paste in, `--write` adds it to your manifest for you; zero dependencies; CI-friendly exit codes, `--json`, `--markdown` and a [GitHub Action](#github-action)

## Why

Apple requires apps to declare why they use certain APIs (`UserDefaults`, file timestamps, `mach_absolute_time`, disk space…) in a privacy manifest. In a React Native app most of those calls live inside third-party native modules you never wrote, so when App Store Connect reports a missing API declaration, it's hard to tell which package triggered it or which reason code to use. This tool shows you.

## Example

Output from a small test project. The package names are made up for the example, and the project path is shortened:

```text
rn-privacy-manifest-check · MyApp
manifest: MyApp/ios/MyApp/PrivacyInfo.xcprivacy

✖ MISSING   System boot time NSPrivacyAccessedAPICategorySystemBootTime
        used by: expo-timer@1.0.0 — mach_absolute_time()
        fix:  add NSPrivacyAccessedAPICategorySystemBootTime with a reason that matches your use, e.g. 35F9.1
              35F9.1: Measure time elapsed between events within the app, or to enable timers.

✖ INVALID   Disk space NSPrivacyAccessedAPICategoryDiskSpace
        declared reasons: C617.1
        not valid for this category: C617.1
        valid codes: 85F4.1, E174.1, 7D9E.1, B728.1
        used by: rn-disk-utils@2.1.0 — FileAttributeKey.systemFreeSize

✖ PKG MFST  File timestamp NSPrivacyAccessedAPICategoryFileTimestamp
        used by: rn-prefs@0.4.0 — NSFileModificationDate
          ! node_modules/rn-prefs/ios/PrivacyInfo.xcprivacy declares it, but the podspec that builds this code (rn-prefs.podspec) does not list that file in resources/resource_bundles, so it is not bundled with it
        a package manifest declares it, but it is not bundled with the code that uses it, or its reason codes are invalid —
        it cannot be relied on. Declare the category in your app manifest, or fix the package (patch its podspec / manifest).
        fix:  add NSPrivacyAccessedAPICategoryFileTimestamp with a reason that matches your use, e.g. C617.1
              C617.1: Access timestamps, size or metadata of files inside the app container, app group container or CloudKit container.

✔ DECLARED  User defaults NSPrivacyAccessedAPICategoryUserDefaults
        declared reasons: CA92.1
        used by: your app (ios/) — UserDefaults

✖ Privacy manifest needs changes: 1 missing, 1 invalid, 1 relying on an unbundled/invalid package manifest (3 native packages scanned).
Run with --verbose to see file and line for each API use.
```

## Usage

Run it from your project root, after `pod install`:

```bash
npx rn-privacy-manifest-check                 # current directory
npx rn-privacy-manifest-check path/to/app     # another project
npx rn-privacy-manifest-check --verbose       # file:line for every API use
npx rn-privacy-manifest-check --snippet       # XML for the missing categories
npx rn-privacy-manifest-check --strict        # also fail when the scan is incomplete
npx rn-privacy-manifest-check --write         # add the missing categories to your manifest
npx rn-privacy-manifest-check --markdown      # the report as Markdown
```

| Option | Description |
| --- | --- |
| `--manifest <file>` | Use this `PrivacyInfo.xcprivacy` instead of auto-detecting |
| `--no-pods` | Don't use `ios/Podfile.lock` or `ios/Pods`; scan npm packages with a `.podspec` (and your `ios/` code) only |
| `--strict` | Also exit `1` when the scan is incomplete: no native package was scanned, or pods in `Podfile.lock` could not be scanned |
| `--verbose` | Show file and line for each API use |
| `--snippet` | Print the XML for missing categories, ready to paste. With `--json` it is added to the JSON as `snippet` |
| `--json` | Machine-readable output |
| `--markdown` | The report as GitHub-flavoured Markdown: a one-line result and a table of categories. With `--snippet`, the XML goes in a fenced block. Can't be combined with `--json` |
| `--write` | Add the missing categories to your `PrivacyInfo.xcprivacy` — see [`--write`](#--write) |
| `-v`, `--version` / `-h`, `--help` | Version / help |

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every category in use is declared (or covered by manifests the packages bundle) |
| `1` | A category is missing, relies on a package manifest that isn't bundled or has invalid codes, the manifest has invalid reason codes, the manifest can't be parsed (including one passed with `--manifest`), or the manifest is not in any target of the Xcode project. With `--strict`: also when the scan is incomplete |
| `2` | Usage error: unknown option, `--json` together with `--markdown`, `--manifest` without a file or pointing at a folder, or a folder / manifest file that doesn't exist |

### `--write`

`--write` adds the categories reported as `MISSING` or `PKG MFST` to the `NSPrivacyAccessedAPITypes` array of your app's `PrivacyInfo.xcprivacy` — the same entries `--snippet` prints.

- **Review the reason codes.** Each category is written with one reason code: the most common one for it (the code `--snippet` shows). That is a starting point, not a statement about your app. Apple requires the reason to match how your app really uses the API, so open the file and change any code that doesn't fit. The tool prints this reminder every time it writes.
- It only adds entries. Nothing is removed, reordered or reformatted: every other key, your comments, the indentation and the line endings stay exactly as they were. Categories already declared — including ones with invalid reason codes — are not touched.
- It never creates a manifest. With no `PrivacyInfo.xcprivacy`, add one in Xcode first (File › New › File › App Privacy) so it is in the app target, then run `--write` again. With Expo's `ios.privacyManifests` in `app.json`, edit `app.json` yourself.
- It writes nothing when the manifest is a binary plist, can't be parsed, or has a layout it can't edit safely — it says why instead.
- Running it twice changes nothing the second time. The file is replaced in one step (temporary file, then rename).
- The report and the exit code describe the project after the file was written. With `--json`, a `write` object says which file and which entries.

### In CI

```yaml
- run: cd ios && pod install
- run: npx rn-privacy-manifest-check --strict
```

`--strict` makes the step fail if `pod install` didn't run or a pod couldn't be scanned, instead of passing on a partial scan.

### GitHub Action

```yaml
name: Privacy manifest
on: pull_request

jobs:
  privacy-manifest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: hanif-2000/rn-privacy-manifest-check@main
        with:
          path: .
          # strict: true     # only after `pod install` — see below
          # args: --no-pods
```

The step fails with the CLI's exit code, and the report is added to the job summary as Markdown.

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | The project folder (the one with `node_modules` and `ios/`) |
| `manifest` | | Use this `PrivacyInfo.xcprivacy` instead of auto-detecting |
| `strict` | `false` | `true`: also fail when the scan is incomplete |
| `summary` | `true` | `true`: add the Markdown report to the job summary |
| `args` | | Extra options, separated by spaces (`--no-pods --verbose`). `--write` is refused: the action never edits files |

- **No macOS runner needed for the check itself.** The tool only reads files (it needs Node 18 or newer, nothing else), so it runs on `ubuntu-latest`. What it reads is another matter: third-party pods live in `ios/Pods`, which exists only after `pod install`, and that does need macOS. On a Linux runner with `ios/Podfile.lock` but no `ios/Pods`, the packages in `node_modules` and your own `ios/` code are scanned, and the pods that could not be scanned are listed in a warning. For the full scan, use `runs-on: macos-latest`, run `pod install` before this step and set `strict: true`.
- **`@main`:** this repository has no version tags yet, so `@main` is the ref that exists. For a build that can't change under you, pin a commit SHA instead.

### From code

```js
import { checkPrivacyManifest } from 'rn-privacy-manifest-check';

const result = checkPrivacyManifest('.', { pods: true, strict: false });
console.log(result.ok, result.complete, result.summary, result.notScanned);
```

`markdownReport(result)` returns the Markdown report as a string, and `writeMissingCategories(result)` does what `--write` does (it returns `{ file, added, error? }` and never throws).

## Statuses

| Status | Meaning |
| --- | --- |
| `DECLARED` | Used, and declared in your app's manifest with valid reason codes |
| `MISSING` | Used by a package, your app or an app extension, but not declared anywhere |
| `INVALID` | Declared with a reason code that doesn't belong to that category, no reasons, or an unknown category name |
| `PKG MFST` | Not in your manifest. A package has a manifest that declares it, but its podspec doesn't list that file as a resource (so it isn't bundled with the code), it uses invalid reason codes, or it can't be parsed. Fails — declare it in your app manifest |
| `PACKAGES` | Not in your manifest, but every package (or app extension) using it bundles its own manifest that declares it with valid codes (or declare it yourself to be safe) |
| `UNUSED` | Declared, but no usage was found in the scanned native code |

## How it works, and its limits

- **Which code:** if `ios/Podfile.lock` exists, the pods listed under `EXTERNAL SOURCES` with a `:path` (React Native and Expo modules, local pods) plus every folder in `ios/Pods`. For a `:path` pod, the pod's folder is scanned, and also any folder its podspec's `source_files` reach outside it (`"../cpp/**/*.{h,cpp}"`), as long as it stays inside the package. Without a `Podfile.lock`: every npm package with a `.podspec` in its root or up to two folders down, including nested `node_modules` and pnpm's `.pnpm` store.
- **What is skipped:**
  - In npm packages and local pods, at any depth: `node_modules`, `android`, `windows`, `macos`, `visionos`, `tvos`, `example`, `examples`, `Example`, `Examples`, `test`, `tests`, `Tests`, `__tests__`, `.git`, `.gradle`. Directly inside the scanned folder only: `docs`, `website`, `fixtures`. In the scanned folder or one level down: `build`.
  - In `ios/Pods/<Pod>`: nothing (CocoaPods only keeps the files the pod's spec lists). `Headers`, `Target Support Files` and `Local Podspecs` are not pods and are not scanned.
  - In your app's `ios/` folder: `Pods`, `build`, `DerivedData`, `fastlane`, `node_modules`, `vendor/bundle`, folders starting with `.`, `*.xcodeproj` / `*.xcworkspace`, and test targets (a folder directly in `ios/` named `*Tests`, or a test target in `project.pbxproj`). A local pod kept inside `ios/` is scanned as the pod, not as app code.
- **App extensions:** a folder directly in `ios/` that is an extension target in `project.pbxproj`, or has an `*Info.plist` with `NSExtension`, is scanned on its own, listed as its own user of each category, and its manifest is never used as the app's. When the app manifest doesn't declare a category the extension uses, the extension's own `PrivacyInfo.xcprivacy` decides (`PACKAGES` if it declares it, `MISSING` if not). When the app manifest does declare it, the category is `DECLARED` either way — but if the extension has no manifest of its own, or its manifest doesn't cover the category, the report adds a note (`note` on that entry in the JSON): an extension is a separate bundle, so it is safer to give it its own manifest. The note doesn't change the exit code.
- **Incomplete scans:** pods in the `PODS` list of `Podfile.lock` that are neither a local `:path` that exists nor a folder in `ios/Pods` are listed in a warning (and in `notScanned` in the JSON). The exit code doesn't change unless you pass `--strict`.
- It reads source files (`.m`, `.mm`, `.swift`, `.h`, `.hpp`, `.c`, `.cc`, `.cpp`), removes comments and string contents, and matches the API names from [Apple's list](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api). A string that is exactly a file-attribute key (`@"NSFileModificationDate"`) counts as a use. Each file is read as its own language: nested `/* /* */ */` comments and `\(…)` interpolation in Swift, `R"delim(…)delim"` raw strings in C++ / Objective-C++ / headers. Windows (CRLF) line endings are fine.
- Code the preprocessor drops in an iOS build is not scanned: `#if 0`, `#if os(macOS)` / `os(tvOS)` / …, `#if TARGET_OS_OSX` / `TARGET_OS_TV` / …, `#ifdef __ANDROID__` / `_WIN32`, and the `#else` of a branch that is always taken. Any condition it doesn't know (`#if DEBUG`, a library's own macro) is scanned on both sides.
- `stat()`, `fstat()`, `statfs()` and the other C functions are matched as calls: not declarations or definitions with the return type on the same line (`int stat(const char *, …);`, `char *stat(…)`, `int FileSystem::stat(…) {`), member calls (`fs->stat(…)`) or the Swift struct initialiser `stat()`. A definition whose return type is on the line above (`int` ⏎ `stat(const char *path, …)`) still looks like a call and is flagged. Swift implicit members (`.creationDate`, `.modificationDate`, `.systemSize`, `.systemFreeSize`) are matched right after `[`, `(`, `,` or `:` — so `attrs[.creationDate]` and `forKey: .creationDate` are, but a member chain continued on a new line or `case .creationDate:` isn't (a later pattern in the same `case`, as in `case .a, .creationDate:`, is — it follows a comma). An argument such as `sort(by: .creationDate)` with your own enum is still flagged; it looks the same as a `FileAttributeKey`.
- **Which manifest:** `--manifest` if given. Otherwise a `PrivacyInfo.xcprivacy` under `ios/` (up to four folders down), preferring the application target named in `*.xcodeproj/project.pbxproj`, then `ios/PrivacyInfo.xcprivacy`, then the folder with an `AppDelegate`. Manifests of app extensions are ignored (and listed); manifests inside `*.xcframework`, `*.framework`, `*.bundle`, `*.app`, `Pods`, `build`, `DerivedData`, `fastlane`, `vendor`, `node_modules` or a folder with a `.podspec` are never the app's. If more than one file qualifies, the report says which one was used. Then Expo's `ios.privacyManifests` in `app.json` — only when `ios/` holds no native project (no `.xcodeproj` / `.xcworkspace`, `Podfile` or `AppDelegate`): when it does, `ios/` is what gets built, and the report tells you to run `npx expo prebuild` or pass `--manifest`. `app.config.js` / `app.config.ts` are **not executed**: the tool says so, and you can pass `--manifest` or check the generated `ios/` manifest instead.
- **Is the manifest in the app?** If `project.pbxproj` has resource build phases and none of them includes the chosen `PrivacyInfo.xcprivacy`, Xcode won't copy it into the app, and the check fails. The file reference is followed through its Xcode groups to the real path, so another target's `PrivacyInfo.xcprivacy` (an extension's) in a build phase doesn't count for the app's. This is skipped when it can't be told: with `--manifest`, with no Xcode project, or when the project uses Xcode 16 synchronized folders.
- **Package manifests:** a package's `PrivacyInfo.xcprivacy` counts only when the podspec that builds the code using the API lists it under `resources` / `resource_bundles` and its reason codes are valid. "The podspec that builds the code" is the one whose `source_files` patterns match the file (with a `Podfile.lock`, only among the pods that are installed); if more than one matches, each of them has to bundle the manifest. When no pattern can be read or none matches, it is the podspec in the nearest folder above the file. Understood: strings, arrays, hashes (the bundle name is not a file), `%w[…]`, `s.resource_bundles['name'] = […]` and `.podspec.json`; commented-out lines are ignored. Podspecs that build that path in Ruby code (variables, `File.join`) aren't understood, and are reported as not bundled; Ruby conditions (`if … end`) are not evaluated. For pods in `ios/Pods`, CocoaPods only installs files the spec lists, so a manifest found there counts.
- It's a static source scan: it can't see inside precompiled binaries (`.xcframework`), and a symbol may appear in code your app never calls. Use `--verbose` to review each match.
- **Pick reason codes yourself.** The suggested code is the most common one for the category; Apple requires the reason to match how your app actually uses the API.

## More packages by Hanif Mohammad

- [rn-firebase-notifications-kit](https://www.npmjs.com/package/rn-firebase-notifications-kit) — Firebase push notifications for React Native in two calls, plus a doctor command that checks your native setup.
- [rn-16kb-check](https://www.npmjs.com/package/rn-16kb-check) — Check APK/AAB builds for Google Play's 16 KB page size requirement and name the package behind each failing library. Also [runs in the browser](https://lightcode.in/tools/16kb-check?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check).
- [eas-config-check](https://www.npmjs.com/package/eas-config-check) — Catch Expo / EAS config mismatches (projectId, bundle IDs, updates URL) before they break a build. Also [runs in the browser](https://lightcode.in/tools/eas-config-check?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check).
- [use-timezone-overlap](https://www.npmjs.com/package/use-timezone-overlap) — A React / React Native hook that shows your working hours in the visitor's time zone.
- [react-native-step-loader](https://www.npmjs.com/package/react-native-step-loader) — A blocking modal for multi-step async work, with progress, slow-step warnings and retry from the failed step.

All packages, with download counts: [hanif-2000.github.io/open-source](https://hanif-2000.github.io/open-source/?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check). Built by [LightCode](https://lightcode.in?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check).

## Sponsors

This tool is free and MIT-licensed. Sponsorship pays for keeping it up to date with new store rules and new React Native / Expo versions.

**[Become the first sponsor →](https://github.com/sponsors/hanif-2000)**

<!-- sponsors -->
<!-- Sponsor names and logos are listed here. -->
<!-- /sponsors -->

## License

MIT © [Hanif Mohammad](https://hanif-2000.github.io?utm_source=npm&utm_medium=readme&utm_campaign=rn-privacy-manifest-check)
