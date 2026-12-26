/** The five required reason API categories Apple defines. */
export type CategoryKey =
  | 'NSPrivacyAccessedAPICategoryFileTimestamp'
  | 'NSPrivacyAccessedAPICategorySystemBootTime'
  | 'NSPrivacyAccessedAPICategoryDiskSpace'
  | 'NSPrivacyAccessedAPICategoryActiveKeyboards'
  | 'NSPrivacyAccessedAPICategoryUserDefaults';

export interface CategoryDefinition {
  /** Human-readable name, e.g. "File timestamp". */
  label: string;
  /** Each pattern and the symbol name reported when it matches, e.g. [/…/, "stat()"]. */
  patterns: Array<[RegExp, string]>;
  /** Approved reason code -> what it allows, e.g. { "C617.1": "…" }. */
  reasons: Record<string, string>;
  /** The reason code suggested when the category is missing. */
  suggested: string;
}

/** Apple's categories, the symbols that trigger each one, and the approved reason codes. */
export const CATEGORIES: Record<CategoryKey, CategoryDefinition>;

export interface CheckOptions {
  /** Use this PrivacyInfo.xcprivacy instead of auto-detecting. Throws if the file can't be read. */
  manifest?: string;
  /** false: don't use ios/Podfile.lock or ios/Pods (scan npm packages with a .podspec, and ios/, only). */
  pods?: boolean;
  /** Make `ok` false when the scan is incomplete (`complete` is false). */
  strict?: boolean;
}

/**
 * ok: used, declared in the app manifest with valid reasons.
 * missing: used, not declared, and not covered by the packages.
 * invalid: declared with bad/no reason codes, or an unknown category.
 * covered-by-packages: not in the app manifest, but every using package bundles its own manifest declaring it.
 * package-manifest: not in the app manifest; a package manifest declares it but is not bundled by its podspec or has invalid reason codes.
 * unused: declared, no usage found.
 */
export type CategoryStatus = 'ok' | 'missing' | 'invalid' | 'covered-by-packages' | 'package-manifest' | 'unused';

/**
 * npm: an npm package with a .podspec. pod: a pod in ios/Pods or a local pod.
 * app: the app's own code in ios/. extension: an app extension in ios/.
 */
export type UnitKind = 'npm' | 'pod' | 'app' | 'extension';

export interface UsageLocation {
  /** Project-relative path, with / separators. */
  file: string;
  /** 1-based line number. */
  line: number;
  symbol: string;
}

export interface UsedBy {
  /** e.g. "react-native-fs@2.20.0", "RNFS (pod)", "your app (ios/)". */
  package: string;
  kind: UnitKind;
  /** Every usage is covered by a manifest the package bundles, with valid reason codes. */
  coveredByOwnManifest: boolean;
  /** Why the package's own manifests don't cover the usage. Empty when covered. */
  manifestProblems: string[];
  /** Distinct symbols found. */
  symbols: string[];
  locations: UsageLocation[];
  /**
   * Only for an app extension, when the app manifest declares the category but the
   * extension's own manifest does not cover it (or it has none). Informational: it
   * does not change `status` or `ok`.
   */
  note?: string;
}

export interface CategoryResult {
  /** A CategoryKey, or the unknown string the app manifest declares (with `unknownCategory`). */
  category: CategoryKey | (string & {});
  label: string;
  status: CategoryStatus;
  /** Reason codes in the app manifest; null when the category is not declared. */
  declaredReasons: string[] | null;
  /** Declared reason codes that are not valid for this category. */
  invalidReasons: string[];
  /** Not set for an unknown category. */
  suggestedReason?: string;
  /** true for a category Apple does not define; always with status "invalid". */
  unknownCategory?: true;
  usedBy: UsedBy[];
}

/**
 * path-missing: Podfile.lock points the pod at a :path that does not exist.
 * no-pods-folder: ios/Pods not found. not-in-pods: the pod is not in ios/Pods.
 */
export interface NotScanned {
  pod: string;
  reason: 'path-missing' | 'no-pods-folder' | 'not-in-pods';
  /** The :path from Podfile.lock, only for "path-missing". */
  path?: string;
}

export interface CheckSummary {
  /** Categories with at least one usage. */
  categoriesUsed: number;
  ok: number;
  missing: number;
  invalid: number;
  packageManifest: number;
  coveredByPackages: number;
  unused: number;
  /** npm packages and pods scanned (not the app or its extensions). */
  packagesScanned: number;
  podsNotScanned: number;
}

export interface CheckResult {
  /** Absolute project folder. */
  project: string;
  /**
   * Where the app's manifest was read from: a file path, "app.json (expo.ios.privacyManifests)",
   * or null when none was found.
   */
  manifest: string | null;
  /** Why the app's manifest could not be read or parsed; null when it could. */
  manifestError: string | null;
  /** The manifest is in ios/ but in no target of project.pbxproj. Fails the check. */
  manifestNotInTarget: boolean;
  /** How native packages were found. */
  discovery: 'Podfile.lock' | 'node_modules';
  warnings: string[];
  /** Pods from Podfile.lock that could not be scanned. */
  notScanned: NotScanned[];
  /** At least one native package was scanned and nothing in Podfile.lock was left out. */
  complete: boolean;
  /** The `strict` option that was used. */
  strict: boolean;
  summary: CheckSummary;
  /** No failing category, the manifest parsed and is in a target; with `strict`, also `complete`. */
  ok: boolean;
  categories: CategoryResult[];
  /**
   * Only in the CLI's `--json --snippet` output: the XML for the missing categories
   * ("" when nothing is missing). `checkPrivacyManifest` itself never sets it.
   */
  snippet?: string;
}

/**
 * Compare a React Native project's required reason API usage with what its
 * privacy manifest declares. Throws if `manifest` is given and can't be read.
 */
export function checkPrivacyManifest(projectDir: string, opts?: CheckOptions): CheckResult;

/** A value read from a plist. <date> and <data> are returned as strings. */
export type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };

/** Parse an XML plist string into plain JS values. Throws on malformed input. */
export function parsePlist(xml: string): PlistValue;

export interface DeclaredApisOptions {
  /** The manifest itself must be a dictionary. */
  root?: boolean;
}

/**
 * Pull the declared categories and their reason codes out of a privacy manifest
 * object (e.g. from parsePlist). Entries are returned as written; nothing is validated
 * against Apple's lists. Throws when the manifest has the wrong shape.
 */
export function declaredApis(manifest: unknown, opts?: DeclaredApisOptions): Map<string, string[]>;

export interface SourceHit {
  category: CategoryKey;
  symbol: string;
  /** 1-based line number. */
  line: number;
}

export interface SourceOptions {
  /**
   * The file's name or path (only the extension is used), so the text is read as the
   * right language: nested block comments and `\( … )` interpolation in `.swift`,
   * C++ raw strings in `.cpp` / `.cc` / `.mm` / `.h` / `.hpp`. Without it, the text is
   * read the lenient way: interpolation and raw strings on, nested comments off.
   */
  file?: string;
}

/** Scan the text of one native source file for required reason API usage. */
export function scanSource(text: string, opts?: SourceOptions): SourceHit[];

/**
 * Remove comments and blank out string and character literals, keeping line
 * numbers. A string that is exactly a file-attribute key name is kept.
 */
export function stripComments(src: string, opts?: SourceOptions): string;
