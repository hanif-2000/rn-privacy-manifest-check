// Apple's required reason API categories, the symbols that trigger each one,
// and the approved reason codes.
// Source: https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api

// Swift implicit member expression used as a value: `.modificationDate` right
// after `[`, `(`, `,` or `:` on the same line (`attrs[.creationDate]`,
// `[.modificationDate: date]`, `value(forKey: .creationDate)`). Not a member
// chain (`asset.creationDate`, or `.creationDate` continuing the line above),
// not a pattern (`case .creationDate:`) and not a key path (`\.creationDate`).
const IMPLICIT = '(?<=[\\[(,:]\\s*)';

// A C function call. Not a member (`obj.stat(`, `obj->stat(`), not part of a
// longer name (`xfstat(`), not `stat()` with no arguments (the Swift struct
// initialiser) and not a declaration with a return type in front
// (`void stat(jsi::Runtime &rt, …)` in generated TurboModule specs), including
// a pointer return (`char *stat(…)`) and a qualified definition
// (`int FileSystem::stat(…)`). `rc = ::stat(…)` and `return fs::stat(…)` are calls.
//
// "A return type in front" means an identifier followed by whitespace. Words
// that can stand in front of a call are not types: statement keywords
// (`if stat(…)`, `guard lstat(…)`, `while fstat(…)` in Swift), an argument
// label or ternary branch (`result: stat(…)`, `y: stat(…)`), and ALL_CAPS
// macros with an underscore (`RETRY_EINTR stat(…)`).
const KEYWORDS = 'return|else|case|default|do|try|await|throw|co_return|co_await|co_yield|if|guard|while|for|in|not|and|or|where|is|as|switch|repeat|defer|until|new|delete|sizeof|typeof|goto|yield';
const MACRO = '[A-Z][A-Z0-9]*_[A-Z0-9_]*';
const TYPE = `(?!(?:${KEYWORDS})\\b)(?!${MACRO}\\s)[A-Za-z_](?:[\\w<>]|::)*[*&]?`;
// `Darwin.stat(…)` / `Foundation.stat(…)` is the C function called through its module.
const MODULES = 'Darwin|Foundation|Glibc|Musl';
const fn = (name) => new RegExp(`(?<!\\w|(?<!\\b(?:${MODULES}))\\.|->|(?:^|[^\\w:])${TYPE}\\s+\\**(?:\\w*::)*)${name}\\s*\\((?!\\s*\\))`);

export const CATEGORIES = {
  NSPrivacyAccessedAPICategoryFileTimestamp: {
    label: 'File timestamp',
    patterns: [
      [/\bNSFileCreationDate\b/, 'NSFileCreationDate'],
      [/\bNSFileModificationDate\b/, 'NSFileModificationDate'],
      [new RegExp(`\\bFileAttributeKey\\.creationDate\\b|${IMPLICIT}\\.creationDate\\b`), 'FileAttributeKey.creationDate'],
      [new RegExp(`\\bFileAttributeKey\\.modificationDate\\b|${IMPLICIT}\\.modificationDate\\b`), 'FileAttributeKey.modificationDate'],
      [/\bfileModificationDate\b/, 'fileModificationDate'],
      [/\b(NSURLContentModificationDateKey|contentModificationDateKey)\b/, 'contentModificationDateKey'],
      [/\b(NSURLCreationDateKey|creationDateKey)\b/, 'creationDateKey'],
      [/\bgetattrlist\s*\(/, 'getattrlist()'],
      [/\bgetattrlistbulk\s*\(/, 'getattrlistbulk()'],
      [/\bfgetattrlist\s*\(/, 'fgetattrlist()'],
      [/\bgetattrlistat\s*\(/, 'getattrlistat()'],
      [fn('stat'), 'stat()'],
      [fn('fstat'), 'fstat()'],
      [fn('fstatat'), 'fstatat()'],
      [fn('lstat'), 'lstat()'],
    ],
    reasons: {
      'DDA9.1': 'Display file timestamps to the person using the device (not sent off-device).',
      'C617.1': 'Access timestamps, size or metadata of files inside the app container, app group container or CloudKit container.',
      '3B52.1': 'Access timestamps of files the user specifically granted access to (e.g. via a document picker).',
      '0A2A.1': 'Third-party SDK wrapper around file timestamp APIs, used only when the app calls it (SDKs only).',
    },
    suggested: 'C617.1',
  },
  NSPrivacyAccessedAPICategorySystemBootTime: {
    label: 'System boot time',
    patterns: [
      // A property access or an Objective-C message send — not a local named systemUptime.
      [/\.systemUptime\b|\bsystemUptime\s*\]/, 'ProcessInfo.systemUptime'],
      // Also matches the function used as a pointer (`clock = mach_absolute_time;`).
      [/\bmach_absolute_time\b/, 'mach_absolute_time()'],
    ],
    reasons: {
      '35F9.1': 'Measure time elapsed between events within the app, or to enable timers.',
      '8FFB.1': 'Calculate absolute timestamps for events within the app (e.g. UIKit or AVFAudio events).',
      '3D61.1': 'Include boot time in an optional, user-submitted bug report.',
    },
    suggested: '35F9.1',
  },
  NSPrivacyAccessedAPICategoryDiskSpace: {
    label: 'Disk space',
    patterns: [
      [/\b(NSURLVolumeAvailableCapacityKey|volumeAvailableCapacityKey)\b/, 'volumeAvailableCapacityKey'],
      [/\b(NSURLVolumeAvailableCapacityForImportantUsageKey|volumeAvailableCapacityForImportantUsageKey)\b/, 'volumeAvailableCapacityForImportantUsageKey'],
      [/\b(NSURLVolumeAvailableCapacityForOpportunisticUsageKey|volumeAvailableCapacityForOpportunisticUsageKey)\b/, 'volumeAvailableCapacityForOpportunisticUsageKey'],
      [/\b(NSURLVolumeTotalCapacityKey|volumeTotalCapacityKey)\b/, 'volumeTotalCapacityKey'],
      [new RegExp(`\\bNSFileSystemFreeSize\\b|\\bFileAttributeKey\\.systemFreeSize\\b|${IMPLICIT}\\.systemFreeSize\\b`), 'FileAttributeKey.systemFreeSize'],
      [new RegExp(`\\bNSFileSystemSize\\b|\\bFileAttributeKey\\.systemSize\\b|${IMPLICIT}\\.systemSize\\b`), 'FileAttributeKey.systemSize'],
      [fn('statfs'), 'statfs()'],
      [fn('statvfs'), 'statvfs()'],
      [fn('fstatfs'), 'fstatfs()'],
      [fn('fstatvfs'), 'fstatvfs()'],
      [/\bgetattrlist\s*\(/, 'getattrlist()'],
      [/\bfgetattrlist\s*\(/, 'fgetattrlist()'],
      [/\bgetattrlistat\s*\(/, 'getattrlistat()'],
    ],
    reasons: {
      '85F4.1': 'Display disk space information to the person using the device.',
      'E174.1': 'Check there is enough disk space to write files, or delete files when space is low.',
      '7D9E.1': 'Include disk space in an optional, user-submitted bug report.',
      'B728.1': 'Health research app informing participants about low disk space.',
    },
    suggested: 'E174.1',
  },
  NSPrivacyAccessedAPICategoryActiveKeyboards: {
    label: 'Active keyboards',
    patterns: [[/\bactiveInputModes\b/, 'UITextInputMode.activeInputModes']],
    reasons: {
      '3EC4.1': 'The app is a custom keyboard app.',
      '54BD.1': 'Present the correct customised UI for text fields based on the active keyboards.',
    },
    suggested: '54BD.1',
  },
  NSPrivacyAccessedAPICategoryUserDefaults: {
    label: 'User defaults',
    patterns: [[/\b(NS)?UserDefaults\b/, 'UserDefaults']],
    reasons: {
      'CA92.1': 'Read and write information only accessible to the app itself.',
      '1C8F.1': 'Read and write information shared within the same App Group.',
      'C56D.1': 'Third-party SDK wrapper around user defaults, used only when the app calls it (SDKs only).',
      'AC6B.1': 'Read managed app configuration (com.apple.configuration.managed) or set MDM feedback.',
    },
    suggested: 'CA92.1',
  },
};

export const CATEGORY_KEYS = Object.keys(CATEGORIES);

export function shortName(category) {
  return category.replace('NSPrivacyAccessedAPICategory', '');
}
