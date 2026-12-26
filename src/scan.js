// Finds required-reason API usage in a React Native project's native iOS code
// (the pods CocoaPods links, npm packages that ship a .podspec, and the app's
// own ios/ sources), and the privacy manifests that cover it.

import fs from 'node:fs';
import path from 'node:path';
import { CATEGORIES } from './apis.js';
import { parsePlist, declaredApis } from './plist.js';

const SOURCE_EXT = new Set(['.m', '.mm', '.swift', '.h', '.hpp', '.c', '.cc', '.cpp']);

// Folders skipped inside an npm package or local pod, at any depth: other
// packages, other platforms' native code, example apps and tests.
const PKG_SKIP = new Set([
  'node_modules', '.git', '.gradle', 'android',
  'example', 'examples', 'Example', 'Examples',
  'test', 'tests', '__tests__', 'Tests',
  'windows', 'macos', 'macOS', 'visionos', 'visionOS', 'tvos', 'tvOS',
]);
// Skipped only directly inside the scanned folder (not deeper, where the same
// name can be real source).
const PKG_SKIP_TOP = new Set(['docs', 'website', 'fixtures']);
// Build output: skipped in the scanned folder and one level down (<pkg>/ios/build).
const pkgSkip = (name, full, depth) => PKG_SKIP.has(name) || (depth === 0 && PKG_SKIP_TOP.has(name)) || (depth <= 1 && name === 'build');
// ios/Pods/<Pod>: CocoaPods only keeps the files the pod's spec lists, so nothing is skipped.
const podsSkip = () => false;
// Folders inside ios/ that are not the app's own source (at any depth).
const APP_SKIP = new Set(['Pods', 'build', 'DerivedData', 'fastlane', 'node_modules']);
const PODS_SKIP = new Set(['Headers', 'Target Support Files', 'Local Podspecs']);
// Folders a privacy manifest search never enters: they belong to someone else.
const NOT_APP_SOURCE = /\.(xcframework|framework|bundle|app|xcarchive|xcodeproj|xcworkspace)$/;

// String literals that are themselves the API: the value of NSFileModificationDate
// is "NSFileModificationDate", and `attrs[@"NSFileModificationDate"]` is a real use.
const KEY_STRINGS = new Set(['NSFileCreationDate', 'NSFileModificationDate', 'NSFileSystemFreeSize', 'NSFileSystemSize']);

const posix = (p) => p.split(path.sep).join('/');

// ---------------------------------------------------------------------------
// Source scanning

/**
 * Remove comments and blank out the contents of string and character literals,
 * keeping line numbers. Handles Swift multi-line strings ("""), raw strings
 * (#"…"#) and string interpolation (\( … ) and \#( … ) are kept as code).
 * A string that is exactly a file-attribute key name ("NSFileModificationDate")
 * is kept, because that string is the API.
 */
export function stripComments(src, opts = {}) {
  const lang = sourceLang(opts.file);
  // Unknown language (no file name given): the behaviour before 0.3.6, plus C++ raw strings.
  const interpolation = lang === 'swift' || lang === null; // \( … ) is Swift only
  const nestedComments = lang === 'swift'; // C block comments do not nest
  const rawCpp = lang === 'cpp' || lang === null; // R"delim( … )delim"
  let out = '';
  let i = 0;
  // Stack of open string contexts. Each: {kind: '"' | '"""' | "'", hashes, depth}
  // `depth` counts parens inside a \( … ) interpolation while we are back in code.
  const stack = [];
  const blank = (ch) => (ch === '\n' ? '\n' : ' ');

  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    const top = stack[stack.length - 1];

    if (top && top.depth === -1) {
      // Inside a string literal.
      const close = top.kind + '#'.repeat(top.hashes);
      if (src.startsWith(close, i)) {
        const raw = src.slice(top.srcStart, i);
        if (KEY_STRINGS.has(raw) && out.length - top.outStart === raw.length) out = out.slice(0, top.outStart) + raw;
        out += close; i += close.length; stack.pop(); continue;
      }
      if (c === '\\') {
        // Interpolation: \( in a normal string, \#( in a #"…"# raw string.
        const open = `\\${'#'.repeat(top.hashes)}(`;
        if (interpolation && top.kind !== "'" && src.startsWith(open, i)) { out += open; i += open.length; top.depth = 0; continue; }
        if (top.hashes === 0) { out += ' ' + blank(n ?? ''); i += 2; continue; }
      }
      if (c === '\n' && top.kind !== '"""') { out += '\n'; i++; stack.pop(); continue; } // unterminated
      out += blank(c); i++;
      continue;
    }

    // Code (top level, or inside a \( … ) interpolation).
    if (top && c === '(') { top.depth++; out += c; i++; continue; }
    if (top && c === ')') {
      if (top.depth === 0) { top.depth = -1; out += c; i++; continue; }
      top.depth--; out += c; i++; continue;
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      let depth = 1;
      while (i < src.length && depth) {
        if (nestedComments && src[i] === '/' && src[i + 1] === '*') { depth++; i += 2; continue; }
        if (src[i] === '*' && src[i + 1] === '/') { depth--; i += 2; continue; }
        if (src[i] === '\n') out += '\n';
        i++;
      }
      continue;
    }
    // Swift raw strings: #"…"#, ##"…"##, #"""…"""#
    if (c === '#') {
      const m = /^(#+)("""|")/.exec(src.slice(i, i + 12));
      if (m) {
        out += m[0]; i += m[0].length;
        stack.push({ kind: m[2], hashes: m[1].length, depth: -1, outStart: out.length, srcStart: i });
        continue;
      }
    }
    // C++ raw string: R"delim( … )delim" (also u8R, uR, UR, LR). Nothing inside is an escape or a comment.
    if (c === '"' && rawCpp && src[i - 1] === 'R' && /(?:^|\W)(?:u8|u|U|L)?R$/.test(src.slice(Math.max(0, i - 4), i))) {
      const m = /^"([^()\\\s"]{0,16})\(/.exec(src.slice(i, i + 19));
      const endTok = m ? `)${m[1]}"` : null;
      const end = m ? src.indexOf(endTok, i + m[0].length) : -1;
      if (end !== -1) {
        const stop = end + endTok.length;
        out += `"${src.slice(i + 1, stop - 1).replace(/[^\n]/g, ' ')}"`;
        i = stop;
        continue;
      }
    }
    if (c === '"') {
      const kind = src.startsWith('"""', i) ? '"""' : '"';
      out += kind; i += kind.length;
      stack.push({ kind, hashes: 0, depth: -1, outStart: out.length, srcStart: i });
      continue;
    }
    if (c === "'") {
      // C/ObjC character literal: '"', '\'', 'abcd'. Only treat it as one when
      // it closes on the same line; otherwise it's a stray apostrophe.
      const m = /^'(?:\\.|[^'\\\n]){1,4}'/.exec(src.slice(i, i + 12));
      if (m) { out += "'" + ' '.repeat(m[0].length - 2) + "'"; i += m[0].length; continue; }
    }
    out += c; i++;
  }
  return out;
}

/** 'swift', 'cpp' (C++ / Objective-C++ / headers), 'c' (C / Objective-C), or null when the file name is not known. */
function sourceLang(file) {
  const ext = typeof file === 'string' ? /\.[A-Za-z]+$/.exec(file)?.[0].toLowerCase() : undefined;
  if (ext === '.swift') return 'swift';
  if (ext === '.cpp' || ext === '.cc' || ext === '.mm' || ext === '.h' || ext === '.hpp') return 'cpp';
  if (ext === '.m' || ext === '.c') return 'c';
  return null;
}

// Preprocessor conditions that are known when building for iOS. Anything else
// is unknown, and unknown code is always scanned.
const MACRO_VALUE = {
  TARGET_OS_IOS: true, TARGET_OS_IPHONE: true, __APPLE__: true,
  TARGET_OS_OSX: false, TARGET_OS_TV: false, TARGET_OS_WATCH: false, TARGET_OS_VISION: false,
  __ANDROID__: false, ANDROID: false, _WIN32: false, _WIN64: false, _MSC_VER: false, __linux__: false, __EMSCRIPTEN__: false,
};
const MACRO_DEFINED = { __APPLE__: true, __ANDROID__: false, _WIN32: false, _WIN64: false, _MSC_VER: false, __linux__: false, __EMSCRIPTEN__: false };

/** Evaluate a #if condition for an iOS build: true, false, or null when unknown. */
export function evalCondition(expr) {
  const tokens = [];
  const re = /\s*(\|\||&&|!|\(|\)|defined\s*\(\s*\w+\s*\)|defined\s+\w+|[A-Za-z_]\w*\s*\(\s*[\w.]*\s*\)|\w+)/y;
  let pos = 0;
  while (pos < expr.length) {
    if (/^\s*$/.test(expr.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(expr);
    if (!m) return null;
    tokens.push(m[1]);
    pos = re.lastIndex;
  }
  let i = 0;
  const not = (v) => (v === null ? null : !v);
  const atom = (t) => {
    let m;
    if (/^\d+$/.test(t)) return Number(t) !== 0;
    if ((m = /^defined\s*\(?\s*(\w+)\s*\)?$/.exec(t))) return Object.hasOwn(MACRO_DEFINED, m[1]) ? MACRO_DEFINED[m[1]] : null;
    if ((m = /^os\s*\(\s*(\w+)\s*\)$/.exec(t))) return m[1] === 'iOS';
    if (/\(/.test(t)) return null; // canImport(…), targetEnvironment(…), arch(…)
    return Object.hasOwn(MACRO_VALUE, t) ? MACRO_VALUE[t] : null;
  };
  const primary = () => {
    const t = tokens[i++];
    if (t === undefined) throw new Error('eof');
    if (t === '!') return not(primary());
    if (t === '(') { const v = or(); if (tokens[i++] !== ')') throw new Error('paren'); return v; }
    if (t === ')' || t === '||' || t === '&&') throw new Error('operator');
    return atom(t);
  };
  const and = () => {
    let v = primary();
    while (tokens[i] === '&&') { i++; const r = primary(); v = (v === false || r === false) ? false : (v === null || r === null ? null : true); }
    return v;
  };
  function or() {
    let v = and();
    while (tokens[i] === '||') { i++; const r = and(); v = (v === true || r === true) ? true : (v === null || r === null ? null : false); }
    return v;
  }
  try { const v = or(); return i === tokens.length ? v : null; } catch { return null; }
}

/**
 * Blank the lines the preprocessor drops in an iOS build: `#if 0`,
 * `#if os(macOS)`, `#if TARGET_OS_OSX`, `#ifdef __ANDROID__`, and the `#else`
 * of a branch that is always taken. Works on comment-stripped text.
 */
export function blankInactiveCode(lines) {
  const stack = []; // {taken: an earlier branch is always true, dead: this branch is never compiled}
  return lines.map((raw) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw; // CRLF files
    const m = /^\s*#\s*(ifdef|ifndef|if|elif|elseif|else|endif)\b(.*)$/.exec(line);
    if (!m) return stack.some((f) => f.dead) ? '' : raw;
    const [, kind, rest] = m;
    const cond = () => {
      if (kind === 'ifdef') return evalCondition(`defined(${rest.trim()})`);
      if (kind === 'ifndef') { const v = evalCondition(`defined(${rest.trim()})`); return v === null ? null : !v; }
      return evalCondition(rest);
    };
    if (kind === 'if' || kind === 'ifdef' || kind === 'ifndef') {
      const v = cond();
      stack.push({ taken: v === true, dead: v === false });
    } else if (stack.length) {
      const f = stack[stack.length - 1];
      if (kind === 'endif') stack.pop();
      else if (f.taken) f.dead = true;
      else if (kind === 'else') f.dead = false;
      else { const v = cond(); f.dead = v === false; f.taken = v === true; }
    }
    return '';
  });
}

/**
 * Scan one source file. Returns [{category, symbol, line}].
 * `opts.file` (a file name or path) tells the scanner which language it is.
 */
export function scanSource(text, opts = {}) {
  const hits = [];
  const lines = blankInactiveCode(stripComments(text, opts).split('\n'));
  lines.forEach((line, idx) => {
    if (!line.trim()) return;
    // A call whose `(` starts the next line: `stat⏎  (path, &st)`.
    let probe = line;
    if (/[A-Za-z_]\w*\s*$/.test(line)) {
      let j = idx + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && /^\s*\(/.test(lines[j])) probe = `${line.trimEnd()}(`;
    }
    for (const [category, def] of Object.entries(CATEGORIES)) {
      for (const [re, symbol] of def.patterns) {
        if (re.test(probe)) hits.push({ category, symbol, line: idx + 1 });
      }
    }
  });
  return hits;
}

/** Walk a folder. `skip(name, fullPath, depth)` decides which sub-folders are left out. */
function walk(dir, onFile, skip = pkgSkip) {
  const stack = [[dir, 0]];
  while (stack.length) {
    const [d, depth] = stack.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!skip(e.name, full, depth) && !e.name.endsWith('.xcodeproj') && !e.name.endsWith('.xcworkspace')) stack.push([full, depth + 1]); }
      else if (e.isFile()) onFile(full, e.name);
    }
  }
}

/** Read a privacy manifest. Returns {declared} or {error}. */
export function readManifestFile(file) {
  let xml;
  try { xml = fs.readFileSync(file, 'utf8'); } catch (err) { return { error: err.message }; }
  if (xml.startsWith('bplist')) return { error: `binary plist: convert it with \`plutil -convert xml1 ${path.basename(file)}\` — only XML manifests can be read` };
  try { return { declared: declaredApis(parsePlist(xml), { root: true }) }; } catch (err) { return { error: err.message }; }
}

/**
 * Scan a set of directories for API usage and privacy manifests.
 * An entry is a folder path, or {dir, match} to scan only the files `match` accepts.
 */
function scanDirs(dirs, { skip = pkgSkip, collectManifests = true } = {}) {
  const usage = new Map(); // category -> [{file, line, symbol}]
  const manifests = [];
  const seen = new Set();
  for (const entry of dirs) {
    const { dir, match } = typeof entry === 'string' ? { dir: entry } : entry;
    walk(dir, (full, name) => {
      if (seen.has(full)) return;
      if (match && !match(full)) return;
      seen.add(full);
      if (name === 'PrivacyInfo.xcprivacy') {
        if (!collectManifests) return;
        const { declared, error } = readManifestFile(full);
        manifests.push({ file: full, declared: declared ?? new Map(), error });
        return;
      }
      if (!SOURCE_EXT.has(path.extname(name))) return;
      let text;
      try { text = fs.readFileSync(full, 'utf8'); } catch { return; }
      for (const hit of scanSource(text, { file: name })) {
        if (!usage.has(hit.category)) usage.set(hit.category, []);
        usage.get(hit.category).push({ file: full, line: hit.line, symbol: hit.symbol });
      }
    }, skip);
  }
  return { usage, manifests };
}

// ---------------------------------------------------------------------------
// Podspecs

const podspecCache = new Map();

const podspecListCache = new Map();

function listPodspecs(dir) {
  if (podspecListCache.has(dir)) return podspecListCache.get(dir);
  let out = [];
  try {
    out = fs.readdirSync(dir)
      .filter((f) => f.endsWith('.podspec') || f.endsWith('.podspec.json'))
      .map((f) => path.join(dir, f));
  } catch { /* not a dir */ }
  podspecListCache.set(dir, out);
  return out;
}

/** Convert a CocoaPods file pattern (glob) to a RegExp over relative paths. */
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end === -1) { re += '\\{'; continue; }
      re += `(?:${glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  // A pattern naming a directory or .bundle also covers files inside it.
  return new RegExp(`^${re}(?:/.*)?$`);
}

/** Drop Ruby `#` comments (full-line and trailing), keeping `#` inside strings. */
function stripRubyComments(text) {
  let out = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === quote || c === '\n') quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; out += c; continue; }
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    out += c;
  }
  return out;
}

/** End index of the bracketed value starting at src[j] (`{…}` or `[…]`), ignoring brackets inside strings. */
function bracketEnd(src, j) {
  let depth = 0;
  let quote = null;
  for (let k = j; k < src.length; k++) {
    const c = src[k];
    if (quote) { if (c === '\\') k++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) return k + 1; }
  }
  return src.length;
}

/**
 * File patterns a podspec assigns to an attribute: `s.<attr> = …`,
 * `s.ios.<attr> = …` and `s.<attr>['name'] = …`. Understands strings, arrays,
 * hashes (values only — the keys of resource_bundles are bundle names, not
 * files) and %w[…] word lists. Commented-out lines are ignored.
 */
export function podspecPatterns(file, attrs) {
  const key = `${file}\0${attrs.join(',')}`;
  if (podspecCache.has(key)) return podspecCache.get(key);
  const patterns = [];
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* unreadable */ }
  if (file.endsWith('.json')) {
    const collect = (spec) => {
      if (!spec || typeof spec !== 'object') return;
      for (const attr of attrs) {
        const add = (x) => { if (typeof x === 'string') patterns.push(x); else if (Array.isArray(x)) x.forEach(add); else if (x && typeof x === 'object') Object.values(x).forEach(add); };
        add(spec[attr]);
      }
      for (const sub of spec.subspecs ?? []) collect(sub);
      if (spec.ios) collect(spec.ios);
    };
    try { collect(JSON.parse(text)); } catch { /* ignore */ }
  } else {
    const src = stripRubyComments(text);
    const re = new RegExp(`\\.(?:${attrs.join('|')})[ \\t]*(?:\\[[^\\]\\n]*\\][ \\t]*)?=(?![=~>])\\s*`, 'g');
    let m;
    while ((m = re.exec(src))) {
      const j = m.index + m[0].length;
      let end;
      if (src[j] === '{' || src[j] === '[') end = bracketEnd(src, j);
      else {
        // To the end of the line; a trailing comma continues on the next line.
        end = j;
        for (;;) {
          let nl = src.indexOf('\n', end);
          if (nl === -1) nl = src.length;
          const line = src.slice(end, nl);
          end = nl;
          if (!/,\s*$/.test(line) || nl === src.length) break;
          end = nl + 1;
        }
      }
      const value = src.slice(j, end);
      for (const w of value.matchAll(/%[wW]([[({<])([^\])}>]*)[\])}>]/g)) patterns.push(...w[2].split(/\s+/).filter(Boolean));
      for (const str of value.matchAll(/(["'])((?:\\.|(?!\1).)*)\1(\s*=>|:(?!:))?/g)) {
        if (str[3]) continue; // 'bundle name' => […]  /  "bundle name": […]
        patterns.push(str[2]);
      }
    }
  }
  podspecCache.set(key, patterns);
  return patterns;
}

const RESOURCE_ATTRS = ['resource_bundles', 'resource_bundle', 'resources', 'resource'];
const SOURCE_ATTRS = ['source_files', 'source_file'];

/** File patterns a podspec lists under resources / resource_bundles. */
export function podspecResourcePatterns(file) {
  return podspecPatterns(file, RESOURCE_ATTRS);
}

/** Does this podspec list the manifest file as a resource? */
export function podspecReferences(podspecFile, manifestFile) {
  const rel = posix(path.relative(path.dirname(podspecFile), manifestFile));
  return podspecResourcePatterns(podspecFile).some((p) => globToRegExp(p.replace(/^\.\//, '')).test(rel));
}

/** Podspecs that own a file: the nearest ancestor folder (up to `root`) that has one. */
function owningPodspecs(file, root) {
  let d = path.dirname(file);
  const stop = path.resolve(root);
  for (;;) {
    const specs = listPodspecs(d);
    if (specs.length) return specs;
    if (path.resolve(d) === stop) break;
    const up = path.dirname(d);
    if (up === d || !up.startsWith(stop)) break;
    d = up;
  }
  return null;
}

/** Every podspec in the folders between a file and `root` (inclusive). */
function ancestorPodspecs(file, root) {
  const out = [];
  let d = path.dirname(file);
  const stop = path.resolve(root);
  for (;;) {
    out.push(...listPodspecs(d));
    if (path.resolve(d) === stop) break;
    const up = path.dirname(d);
    if (up === d || !up.startsWith(stop)) break;
    d = up;
  }
  return out;
}

const specSourceCache = new Map();

/**
 * What a podspec's `source_files` say: {matchers, opaque}. `opaque` means it
 * assigns source_files in a way that can't be read (a Ruby variable, a method
 * call without string arguments, "#{…}"), so it may build files we can't see.
 */
function specSources(spec) {
  if (specSourceCache.has(spec)) return specSourceCache.get(spec);
  const patterns = podspecPatterns(spec, SOURCE_ATTRS);
  let opaque = patterns.some((p) => p.includes('#{'));
  if (!patterns.length && !spec.endsWith('.json')) {
    try { opaque = /\.source_files?[ \t]*=(?![=~>])/.test(stripRubyComments(fs.readFileSync(spec, 'utf8'))); } catch { /* unreadable */ }
  }
  const matchers = [];
  for (const p of patterns) {
    const clean = p.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!clean || p.includes('#{')) continue;
    // `up`: the pattern itself leaves the podspec's folder ("../cpp/**"). Only such a
    // pattern can match a file outside it; "**/*.h" never reaches a sibling folder.
    try { matchers.push({ re: globToRegExp(clean), up: clean.startsWith('../') }); } catch { opaque = true; }
  }
  const info = { matchers, opaque };
  specSourceCache.set(spec, info);
  return info;
}

const podNameOf = (spec) => path.basename(spec).replace(/\.podspec(\.json)?$/, '');

/**
 * The podspecs that build a source file. Returns {specs, all}.
 * When a podspec's `source_files` patterns cover the file, those podspecs are
 * the answer, and `all` is true: every one of them has to bundle the manifest
 * (a file built into two pods is in two binaries). A nearer podspec whose
 * patterns can't be read is kept in the list too, so an unknown is never read
 * as "covered". When no pattern covers the file, it falls back to the nearest
 * folder that has a podspec (`all` false: any of them will do, as before).
 */
function buildingPodspecs(file, unit) {
  const nearest = owningPodspecs(file, unit.root) ?? findPodspecs(unit.root, 2);
  let candidates = [...new Set([...ancestorPodspecs(file, unit.root), ...findPodspecs(unit.root, 2)])];
  // With a Podfile.lock we know which of the package's pods are installed.
  if (unit.pods?.length) {
    const installed = candidates.filter((s) => unit.pods.includes(podNameOf(s)));
    if (installed.length) candidates = installed;
  }
  const covering = candidates.filter((s) => {
    const rel = posix(path.relative(path.dirname(s), file));
    const outside = rel.startsWith('../');
    return specSources(s).matchers.some((m) => (!outside || m.up) && m.re.test(rel));
  });
  if (!covering.length) return { specs: nearest, all: false };
  const unknown = nearest.filter((s) => !covering.includes(s) && specSources(s).opaque);
  return { specs: [...covering, ...unknown], all: true };
}

/** Find .podspec files at most `depth` folders below dir. */
function findPodspecs(dir, depth = 2) {
  const found = [...listPodspecs(dir)]; // a copy: the cached list must stay this folder's own
  if (depth === 0) return found;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const e of ents) {
    if (e.isDirectory() && !e.name.startsWith('.') && !PKG_SKIP.has(e.name) && !PKG_SKIP_TOP.has(e.name) && e.name !== 'build') found.push(...findPodspecs(path.join(dir, e.name), depth - 1));
  }
  return found;
}

// ---------------------------------------------------------------------------
// Package discovery

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function realpath(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

/**
 * Every package in a node_modules tree: scoped packages, nested node_modules
 * and the pnpm store (.pnpm). Symlinks are resolved and de-duplicated, so
 * link cycles terminate.
 */
export function listPackages(nodeModules) {
  const out = [];
  const seenPkg = new Set();
  const seenNm = new Set();
  const queue = [nodeModules];
  while (queue.length) {
    const nm = queue.shift();
    const realNm = realpath(nm);
    if (!realNm || seenNm.has(realNm)) continue;
    seenNm.add(realNm);
    let names;
    try { names = fs.readdirSync(nm); } catch { continue; }
    const pkgDirs = [];
    for (const name of names) {
      if (name === '.pnpm') {
        let entries = [];
        try { entries = fs.readdirSync(path.join(nm, name)); } catch { /* ignore */ }
        for (const e of entries) queue.push(path.join(nm, name, e, 'node_modules'));
        continue;
      }
      if (name.startsWith('.')) continue;
      const dir = path.join(nm, name);
      if (name.startsWith('@')) {
        let subs = [];
        try { subs = fs.readdirSync(dir); } catch { /* not a dir */ }
        for (const sub of subs) pkgDirs.push(path.join(dir, sub));
      } else pkgDirs.push(dir);
    }
    for (const dir of pkgDirs) {
      const real = realpath(dir);
      if (!real || seenPkg.has(real)) continue;
      try { if (!fs.statSync(real).isDirectory()) continue; } catch { continue; }
      seenPkg.add(real);
      out.push(real);
      queue.push(path.join(real, 'node_modules'));
    }
  }
  return out;
}

function pkgLabel(dir) {
  const pkg = readJson(path.join(dir, 'package.json'));
  if (pkg?.name) return pkg.version ? `${pkg.name}@${pkg.version}` : pkg.name;
  return path.basename(dir);
}

/** The npm package folder that contains `dir` (null when not inside node_modules). */
function packageRoot(dir) {
  const parts = dir.split(path.sep);
  const i = parts.lastIndexOf('node_modules');
  if (i === -1 || i === parts.length - 1) return null;
  const n = parts[i + 1].startsWith('@') ? 2 : 1;
  if (parts.length < i + 1 + n) return null;
  return parts.slice(0, i + 1 + n).join(path.sep);
}

/**
 * A pod reached through a symlinked package (node_modules/my-mod -> ../packages/my-mod):
 * the resolved pod folder is no longer inside node_modules, but the path as
 * written in Podfile.lock is. Returns the real folder of that package when it
 * has a package.json and contains the pod folder, else null.
 */
function linkedPackageRoot(writtenDir, realDir) {
  const linked = packageRoot(writtenDir);
  const real = linked && realpath(linked);
  if (!real || !fs.existsSync(path.join(real, 'package.json'))) return null;
  return realDir === real || realDir.startsWith(real + path.sep) ? real : null;
}

/**
 * A file's path relative to the project. Pod folders are resolved through
 * symlinks, so when the project path itself goes through one (/tmp, a linked
 * workspace) the resolved project path is the right base.
 */
export function relPath(projectDir, file) {
  const direct = path.relative(projectDir, file);
  if (!direct.startsWith('..')) return direct;
  const real = realpath(projectDir);
  const viaReal = real ? path.relative(real, file) : direct;
  return viaReal.startsWith('..') ? direct : viaReal;
}

/** Parse EXTERNAL SOURCES from ios/Podfile.lock: [{pod, path?, podspec?}] */
export function parsePodfileLock(text) {
  const out = [];
  text = text.replace(/\r/g, ''); // CRLF checkouts
  const start = text.search(/^EXTERNAL SOURCES:\s*$/m);
  if (start === -1) return out;
  const lines = text.slice(start).split('\n').slice(1);
  let cur = null;
  for (const line of lines) {
    if (/^\S/.test(line)) break; // next top-level section
    let m;
    if ((m = /^ {2}(?:"([^"]+)"|([^\s:][^:]*)):\s*$/.exec(line))) { cur = { pod: m[1] ?? m[2] }; out.push(cur); }
    else if (cur && (m = /^ {4}:(path|podspec):\s*"?([^"]*?)"?\s*$/.exec(line))) cur[m[1]] = m[2];
  }
  return out;
}

/** Names of the pods in the PODS section of ios/Podfile.lock (subspecs folded into their pod). */
export function parsePodfileLockPods(text) {
  const names = new Set();
  text = text.replace(/\r/g, '');
  const start = text.search(/^PODS:\s*$/m);
  if (start === -1) return [];
  for (const line of text.slice(start).split('\n').slice(1)) {
    if (/^\S/.test(line)) break;
    const m = /^ {2}- "?([^\s"(:]+)/.exec(line);
    if (m) names.add(m[1].split('/')[0]);
  }
  return [...names];
}

const GLOB_CHARS = /[*?{[]/;

/**
 * Source folders a podspec reaches outside its own folder, e.g.
 * `s.source_files = "ios/x.{h,mm}", "../cpp/x.{h,cpp}"`, limited to `within`.
 * Returns [{dir, match}] for scanDirs. Patterns built in Ruby code are not understood.
 */
function outsideSources(podDir, podName, within) {
  const out = [];
  let specs = listPodspecs(podDir);
  const named = specs.filter((f) => path.basename(f).replace(/\.podspec(\.json)?$/, '') === podName);
  if (named.length) specs = named;
  for (const spec of specs) {
    for (const raw of podspecPatterns(spec, SOURCE_ATTRS)) {
      const pattern = raw.replace(/^\.\//, '');
      if (!pattern.startsWith('../') || pattern.includes('#{')) continue;
      const literal = [];
      for (const part of pattern.split('/')) { if (GLOB_CHARS.test(part)) break; literal.push(part); }
      let base = realpath(path.resolve(podDir, literal.join('/')));
      if (!base) continue;
      try { if (!fs.statSync(base).isDirectory()) base = path.dirname(base); } catch { continue; }
      if (base !== within && !base.startsWith(within + path.sep)) continue;
      const re = globToRegExp(pattern);
      out.push({ dir: base, match: (file) => re.test(posix(path.relative(podDir, file))) });
    }
  }
  return out;
}

/**
 * Group pod folders by the npm package (or local folder) they live in.
 * Returns {units, resolved: Set(pod names), unresolved: [{pod, path}]}.
 */
function unitsFromPodfileLock(projectDir, lockFile) {
  const iosDir = path.dirname(lockFile);
  const groups = new Map(); // root -> {root, dirs:Set, pods:[], podDirs:[]}
  const resolved = new Set();
  const unresolved = [];
  for (const ext of parsePodfileLock(fs.readFileSync(lockFile, 'utf8'))) {
    if (!ext.path) continue; // :podspec sources are downloaded into ios/Pods
    const dir = realpath(path.resolve(iosDir, ext.path));
    if (!dir) { unresolved.push({ pod: ext.pod, path: ext.path }); continue; }
    resolved.add(ext.pod);
    const root = packageRoot(dir) ?? linkedPackageRoot(path.resolve(iosDir, ext.path), dir) ?? dir;
    if (!groups.has(root)) groups.set(root, { root, dirs: new Set(), pods: [], podDirs: [] });
    const g = groups.get(root);
    g.dirs.add(dir);
    g.pods.push(ext.pod);
    g.podDirs.push({ pod: ext.pod, dir });
  }
  const project = realpath(projectDir) ?? projectDir;
  const units = [];
  for (const g of groups.values()) {
    // Drop folders nested inside another listed folder.
    const dirs = [...g.dirs].sort();
    const top = dirs.filter((d) => !dirs.some((o) => o !== d && d.startsWith(o + path.sep)));
    const isPkg = fs.existsSync(path.join(g.root, 'package.json'));
    // Sources the podspec pulls in from outside its folder (inside the package, or the project for a local pod).
    const extra = g.podDirs.flatMap(({ pod, dir }) => outsideSources(dir, pod, isPkg ? g.root : project));
    units.push({ name: isPkg ? pkgLabel(g.root) : `${g.pods[0]} (local pod)`, kind: isPkg ? 'npm' : 'pod', root: g.root, dirs: top, scan: [...top, ...extra], pods: g.pods });
  }
  return { units, resolved, unresolved };
}

function unitsFromNodeModules(projectDir) {
  const units = [];
  for (const dir of listPackages(path.join(projectDir, 'node_modules'))) {
    const specs = findPodspecs(dir, 2);
    if (!specs.length) continue;
    units.push({ name: pkgLabel(dir), kind: 'npm', root: dir, dirs: [dir], scan: [dir] });
  }
  return units;
}

// ---------------------------------------------------------------------------
// App manifest discovery

function pbxprojTexts(iosDir) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(iosDir); } catch { return out; }
  for (const e of ents.filter((x) => x.endsWith('.xcodeproj'))) {
    try { out.push(fs.readFileSync(path.join(iosDir, e, 'project.pbxproj'), 'utf8')); } catch { /* unreadable */ }
  }
  return out;
}

/** Application, extension and test target names from ios/*.xcodeproj/project.pbxproj. */
export function xcodeTargets(iosDir) {
  const apps = [];
  const extensions = [];
  const tests = [];
  for (const text of pbxprojTexts(iosDir)) {
    for (const m of text.matchAll(/=\s*\{\s*isa = PBXNativeTarget;([\s\S]*?)\n\s*\};/g)) {
      const body = m[1];
      const name = /\n\s*name = "?([^";\n]+)"?;/.exec(body)?.[1];
      const type = /productType = "([^"]+)"/.exec(body)?.[1] ?? '';
      if (!name) continue;
      if (type === 'com.apple.product-type.application') apps.push(name);
      else if (/extension|watchapp|app-clip/i.test(type)) extensions.push(name);
      else if (/unit-test|ui-testing/.test(type)) tests.push(name);
    }
  }
  return { apps, extensions, tests };
}

/** PBXGroup objects of a project.pbxproj: {parentOf: Map(childId -> groupId), info: Map(groupId -> {path, sourceTree})}. */
function pbxGroups(text) {
  const parentOf = new Map();
  const info = new Map();
  for (const m of text.matchAll(/(\w+)\s*(?:\/\*.*?\*\/\s*)?=\s*\{\s*isa = PBX(?:Group|VariantGroup);([\s\S]*?)\}\s*;/g)) {
    const [, id, body] = m;
    info.set(id, { path: /\bpath = "?([^";]+)"?;/.exec(body)?.[1], sourceTree: /\bsourceTree = "?([^";]+)"?;/.exec(body)?.[1] });
    const children = /\bchildren = \(([\s\S]*?)\);/.exec(body)?.[1] ?? '';
    for (const c of children.replace(/\/\*.*?\*\//g, '').matchAll(/\w+/g)) parentOf.set(c[0], id);
  }
  return { parentOf, info };
}

/**
 * The path of a file reference relative to the folder that holds the
 * .xcodeproj (ios/), following its groups. null when it can't be worked out.
 */
function pbxFilePath(id, refPath, sourceTree, { parentOf, info }) {
  const parts = [refPath];
  let tree = sourceTree;
  let cur = id;
  for (let guard = 0; guard < 64; guard++) {
    if (tree === 'SOURCE_ROOT') break;
    if (tree !== '<group>') return null;
    const parent = parentOf.get(cur);
    if (parent === undefined) {
      // Only the project's main group has no parent; a file reference must be in some group.
      if (cur === id) return null;
      break;
    }
    const g = info.get(parent);
    if (g.path) parts.unshift(g.path);
    tree = g.sourceTree;
    cur = parent;
  }
  const full = path.posix.normalize(parts.join('/'));
  return full.startsWith('../') || full.startsWith('/') ? null : full;
}

/**
 * Is this manifest (path relative to ios/, with /) a member of a target in
 * project.pbxproj? true / false, or null when it can't be told: no project,
 * a project without resource build phases, or an Xcode 16 synchronized folder
 * (files in those are bundled without being listed).
 */
export function manifestInXcodeTarget(iosDir, rel) {
  let verdict = null;
  for (const text of pbxprojTexts(iosDir)) {
    if (/PBXFileSystemSynchronizedRootGroup/.test(text)) return null;
    if (!/isa = PBXResourcesBuildPhase;/.test(text)) continue;
    verdict = verdict ?? false;
    const groups = pbxGroups(text);
    for (const m of text.matchAll(/\/\* PrivacyInfo\.xcprivacy in [^*]+\*\/ = \{isa = PBXBuildFile; fileRef = (\w+)/g)) {
      const ref = new RegExp(`\\b${m[1]}\\b[^=\\n]*= \\{isa = PBXFileReference;([^}]*)\\}`).exec(text);
      const refPath = ref && /\bpath = "?([^";]+)"?;/.exec(ref[1])?.[1];
      if (!refPath) { verdict = true; continue; }
      // Where the reference really points, worked out through its groups.
      const full = pbxFilePath(m[1], refPath, /\bsourceTree = "?([^";]+)"?;/.exec(ref[1])?.[1], groups);
      if (full !== null) { if (full === rel) verdict = true; continue; }
      // Not resolvable (an unusual sourceTree, a group we can't find): a path
      // stored relative to its group can be any suffix of the real one.
      if (`/${rel}`.endsWith(`/${refPath.replace(/^\.\//, '')}`)) verdict = true;
    }
  }
  return verdict;
}

function findManifestFiles(dir, depth, rel = '') {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  // A folder with a podspec is a local pod, not the app.
  if (rel && ents.some((e) => e.isFile() && /\.podspec(\.json)?$/.test(e.name))) return out;
  for (const e of ents) {
    if (e.isFile() && e.name === 'PrivacyInfo.xcprivacy') out.push(path.join(rel, e.name));
    else if (e.isDirectory() && depth > 0 && !APP_SKIP.has(e.name) && !e.name.startsWith('.') && e.name !== 'vendor'
      && !NOT_APP_SOURCE.test(e.name)) {
      out.push(...findManifestFiles(path.join(dir, e.name), depth - 1, path.join(rel, e.name)));
    }
  }
  return out;
}

/** Does this folder hold an app extension? Any *Info.plist in it with an NSExtension key. */
function isExtensionFolder(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return false; }
  return names.filter((f) => /Info\.plist$/.test(f)).some((f) => {
    try { return /<key>NSExtension<\/key>/.test(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return false; }
  });
}

function hasAppDelegate(dir) {
  try { return fs.readdirSync(dir).some((f) => /^AppDelegate\.(swift|m|mm)$/.test(f)); } catch { return false; }
}

/** Top-level folders of ios/ that hold an app extension. */
function extensionFolders(iosDir) {
  const { extensions } = xcodeTargets(iosDir);
  let ents = [];
  try { ents = fs.readdirSync(iosDir, { withFileTypes: true }); } catch { return []; }
  return ents
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !APP_SKIP.has(e.name) && !NOT_APP_SOURCE.test(e.name))
    .filter((e) => extensions.includes(e.name) || isExtensionFolder(path.join(iosDir, e.name)))
    .map((e) => e.name);
}

/**
 * Pick the main app's PrivacyInfo.xcprivacy under ios/ (never an extension's,
 * a framework's or a local pod's). Returns {file, skipped, others}.
 */
export function pickAppManifest(iosDir) {
  const candidates = findManifestFiles(iosDir, 4);
  if (!candidates.length) return { file: null, skipped: [], others: [] };
  const { apps, extensions } = xcodeTargets(iosDir);
  const top = (rel) => rel.split(path.sep)[0];
  const skipped = [];
  const usable = candidates.filter((rel) => {
    const first = top(rel);
    const folder = path.join(iosDir, path.dirname(rel));
    const ext = extensions.includes(first) || isExtensionFolder(path.join(iosDir, first)) || isExtensionFolder(folder);
    if (ext) skipped.push(rel);
    return !ext;
  });
  const rank = (rel) => {
    const first = top(rel);
    if (apps.includes(first)) return 0;
    if (rel === 'PrivacyInfo.xcprivacy') return 1;
    if (hasAppDelegate(path.join(iosDir, first))) return 2;
    return 3;
  };
  usable.sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b));
  const abs = (r) => path.join(iosDir, r);
  return { file: usable.length ? abs(usable[0]) : null, skipped: skipped.map(abs), others: usable.slice(1).map(abs) };
}

const DYNAMIC_EXPO_CONFIGS = ['app.config.js', 'app.config.ts', 'app.config.cjs', 'app.config.mjs'];

/** Locate the app's own privacy manifest (or Expo config). */
export function findAppManifest(projectDir, override) {
  if (override) {
    // A file that isn't there is a usage error; one that can't be parsed is a finding.
    try { fs.accessSync(override, fs.constants.R_OK); } catch (err) { throw new Error(`Could not read privacy manifest ${override}: ${err.message}`); }
    if (fs.statSync(override).isDirectory()) throw new Error(`Could not read privacy manifest ${override}: it is a folder — pass the PrivacyInfo.xcprivacy file itself`);
    const { declared, error } = readManifestFile(override);
    return { source: override, declared: declared ?? new Map(), error, notes: [] };
  }
  const notes = [];
  const dynamic = DYNAMIC_EXPO_CONFIGS.find((f) => fs.existsSync(path.join(projectDir, f)));
  const iosDir = path.join(projectDir, 'ios');
  let nativeProject = false;
  if (fs.existsSync(iosDir)) {
    const { file, skipped, others } = pickAppManifest(iosDir);
    for (const s of skipped) notes.push(`ignored ${path.relative(projectDir, s)} (app extension, not the main app)`);
    if (file) {
      if (others.length) notes.push(`more than one PrivacyInfo.xcprivacy could be the app's: using ${path.relative(projectDir, file)}, not ${others.map((o) => path.relative(projectDir, o)).join(', ')} — pass --manifest to choose`);
      const { declared, error } = readManifestFile(file);
      const inTarget = manifestInXcodeTarget(iosDir, posix(path.relative(iosDir, file)));
      return { source: file, declared: declared ?? new Map(), error, notInTarget: inTarget === false, notes };
    }
    // A real native project: an Xcode project, a Podfile, or a target folder with an AppDelegate.
    try {
      nativeProject = fs.readdirSync(iosDir, { withFileTypes: true }).some((e) => /\.(xcodeproj|xcworkspace)$/.test(e.name) || e.name === 'Podfile'
        || (e.isDirectory() && hasAppDelegate(path.join(iosDir, e.name))));
    } catch { /* ignore */ }
  }
  // Expo: ios.privacyManifests in app.json
  for (const cfg of ['app.json', 'app.config.json']) {
    const f = path.join(projectDir, cfg);
    if (!fs.existsSync(f)) continue;
    const json = readJson(f);
    if (!json) { notes.push(`could not parse ${cfg}`); continue; }
    const pm = (json.expo ?? json).ios?.privacyManifests;
    if (pm) {
      if (nativeProject) {
        // ios/ is what gets built, and it has no manifest: the config has not been applied to it.
        notes.push(`${cfg} declares ios.privacyManifests, but the native project in ios/ has no PrivacyInfo.xcprivacy and ios/ is what gets built — run \`npx expo prebuild\` to regenerate it, or pass --manifest`);
        return { source: null, declared: new Map(), notes };
      }
      if (dynamic) notes.push(`${dynamic} can change this config and was not evaluated`);
      const source = `${cfg} (expo.ios.privacyManifests)`;
      try { return { source, declared: declaredApis(pm, { root: true }), notes }; } catch (err) { return { source, declared: new Map(), error: err.message, notes }; }
    }
  }
  if (dynamic) {
    notes.push(`found ${dynamic}, cannot evaluate statically — pass --manifest or check the generated ios/ manifest`);
    return { source: null, declared: new Map(), dynamicConfig: dynamic, notes };
  }
  return { source: null, declared: new Map(), notes };
}

// ---------------------------------------------------------------------------

/**
 * Scan a project.
 * @param {string} projectDir
 * @param {{manifest?: string, pods?: boolean}} [opts]
 */
export function scanProject(projectDir, opts = {}) {
  // The podspec caches hold what was read from disk, keyed by path. They are good for one scan only:
  // a second scan in the same process (the API called again after a file changed, a watch script,
  // the browser version of this tool) must read the files again.
  podspecCache.clear();
  podspecListCache.clear();
  specSourceCache.clear();
  const units = [];
  const notScanned = []; // [{pod, reason, path?}]
  const iosDir = path.join(projectDir, 'ios');
  const lockFile = path.join(iosDir, 'Podfile.lock');
  const podsDir = path.join(iosDir, 'Pods');
  const useLock = opts.pods !== false && fs.existsSync(lockFile);
  const usePods = opts.pods !== false && fs.existsSync(podsDir);
  let sources;
  let resolved = new Set();
  if (useLock) {
    const lock = unitsFromPodfileLock(projectDir, lockFile);
    sources = lock.units;
    resolved = lock.resolved;
    for (const u of lock.unresolved) notScanned.push({ pod: u.pod, reason: 'path-missing', path: u.path });
  } else sources = unitsFromNodeModules(projectDir);

  for (const u of sources) {
    const { usage, manifests } = scanDirs(u.scan);
    units.push({ ...u, dir: u.root, usage, manifests });
  }

  const inPods = new Set();
  if (usePods) {
    for (const ent of fs.readdirSync(podsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || PODS_SKIP.has(ent.name) || ent.name.endsWith('.xcodeproj')) continue;
      inPods.add(ent.name);
      const dir = path.join(podsDir, ent.name);
      const { usage, manifests } = scanDirs([dir], { skip: podsSkip });
      // CocoaPods only installs the files a pod's spec lists, so a manifest
      // present here was listed by the spec.
      units.push({ name: `${ent.name} (pod)`, kind: 'pod', root: dir, dir, dirs: [dir], usage, manifests, trustManifests: true });
    }
  }

  // Pods the lock file lists that are neither a local :path nor in ios/Pods.
  if (useLock) {
    const missing = new Set(notScanned.map((n) => n.pod));
    for (const pod of parsePodfileLockPods(fs.readFileSync(lockFile, 'utf8'))) {
      if (resolved.has(pod) || inPods.has(pod) || missing.has(pod)) continue;
      notScanned.push({ pod, reason: usePods ? 'not-in-pods' : 'no-pods-folder' });
    }
  }

  // The app's own native code in ios/ (AppDelegate, custom modules), and each
  // app extension as its own unit with its own manifest.
  if (fs.existsSync(iosDir)) {
    const extNames = extensionFolders(iosDir);
    const { tests } = xcodeTargets(iosDir);
    // Folders already scanned as a pod (a local pod kept inside ios/) or as an extension.
    const taken = new Set();
    for (const u of units) for (const d of u.dirs) taken.add(realpath(d) ?? d);
    for (const name of extNames) taken.add(realpath(path.join(iosDir, name)));
    const inside = (name, full, depth) => name.startsWith('.') || APP_SKIP.has(name)
      || (name === 'bundle' && path.basename(path.dirname(full)) === 'vendor') // Bundler's vendor/bundle (Ruby gems)
      || (depth === 0 && (tests.includes(name) || /Tests$/.test(name))); // test targets (MyAppTests, MyAppUITests) are not shipped
    const skip = (name, full, depth) => inside(name, full, depth) || taken.has(realpath(full));
    const { usage } = scanDirs([iosDir], { skip, collectManifests: false });
    units.push({ name: 'your app (ios/)', kind: 'app', root: iosDir, dir: iosDir, dirs: [iosDir], usage, manifests: [] });
    for (const name of extNames) {
      const dir = path.join(iosDir, name);
      // depth + 1: this folder is itself one level inside ios/.
      const scanned = scanDirs([dir], { skip: (n, full, depth) => inside(n, full, depth + 1) });
      units.push({ name: `app extension ${name} (ios/${name})`, kind: 'extension', root: dir, dir, dirs: [dir], usage: scanned.usage, manifests: scanned.manifests, trustManifests: true });
    }
  }

  return {
    app: findAppManifest(projectDir, opts.manifest),
    units,
    notScanned,
    discovery: useLock ? 'Podfile.lock' : 'node_modules',
  };
}

/**
 * For one usage in a unit, find the manifests that legitimately cover it:
 * they declare the category with only valid reason codes, and (for npm/local
 * pods) the owning podspec lists the manifest as a resource.
 * Returns {covered, problems: [string]}.
 */
export function coverageFor(unit, category, hits, projectDir) {
  const valid = Object.keys(CATEGORIES[category].reasons);
  const rel = (f) => relPath(projectDir, f);
  // A manifest that can't be parsed covers nothing — say so instead of ignoring it.
  const broken = unit.manifests.filter((m) => m.error).map((m) => `its manifest ${rel(m.file)} could not be parsed (${m.error})`);
  const declaring = unit.manifests.filter((m) => m.declared.has(category));
  if (!declaring.length) return { covered: false, problems: broken };
  const problems = new Map(); // message key -> message (grouped per manifest)
  const unbundled = new Map(); // manifest file -> Set(podspec names)
  const goodManifest = (m) => {
    const reasons = m.declared.get(category);
    const bad = reasons.filter((r) => !valid.includes(r));
    if (!reasons.length) { problems.set(m.file, `its manifest ${rel(m.file)} declares this category with no reason codes`); return false; }
    if (bad.length) { problems.set(m.file, `its manifest ${rel(m.file)} uses reason codes not valid for this category: ${bad.join(', ')}`); return false; }
    return true;
  };
  let covered = true;
  for (const h of hits) {
    let ok = false;
    if (unit.trustManifests) {
      ok = declaring.some(goodManifest);
    } else {
      const { specs, all } = buildingPodspecs(h.file, unit);
      for (const m of declaring) {
        const lacking = specs.filter((s) => !podspecReferences(s, m.file));
        const referenced = all ? lacking.length === 0 : lacking.length < specs.length;
        if (!referenced) {
          if (!unbundled.has(m.file)) unbundled.set(m.file, new Set());
          for (const s of lacking) unbundled.get(m.file).add(path.basename(s));
          continue;
        }
        if (goodManifest(m)) { ok = true; break; }
      }
    }
    if (!ok) { covered = false; }
  }
  if (covered) return { covered, problems: [] };
  for (const [file, specs] of unbundled) {
    if (problems.has(file)) continue;
    const names = [...specs];
    const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ') || 'no podspec';
    problems.set(file, `${rel(file)} declares it, but the podspec that builds this code (${list}) does not list that file in resources/resource_bundles, so it is not bundled with it`);
  }
  return { covered, problems: [...problems.values(), ...broken] };
}
