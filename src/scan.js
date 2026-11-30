// Finds required-reason API usage in a React Native project's native iOS code
// (the pods CocoaPods links, npm packages that ship a .podspec, and the app's
// own ios/ sources), and the privacy manifests that cover it.

import fs from 'node:fs';
import path from 'node:path';
import { CATEGORIES } from './apis.js';
import { parsePlist, declaredApis } from './plist.js';

const SOURCE_EXT = new Set(['.m', '.mm', '.swift', '.h', '.hpp', '.c', '.cc', '.cpp']);
const SKIP_DIRS = new Set([
  'node_modules', 'android', 'build', '.git', '.gradle', 'example', 'examples', 'Example',
  'test', 'tests', '__tests__', 'Tests', 'docs', 'website', 'fixtures',
  // Other platforms' native code is not compiled into the iOS app.
  'windows', 'macos', 'macOS', 'visionos', 'visionOS', 'tvos', 'tvOS',
]);
// Folders inside ios/ that are not the app's own source.
const APP_SKIP_DIRS = new Set(['Pods', 'build', 'DerivedData', 'fastlane', 'vendor', '.bundle']);
const PODS_SKIP = new Set(['Headers', 'Target Support Files', 'Local Podspecs']);

// ---------------------------------------------------------------------------
// Source scanning

/**
 * Remove comments and blank out the contents of string and character literals,
 * keeping line numbers. Handles Swift multi-line strings ("""), raw strings
 * (#"…"#) and string interpolation (\( … ) is kept as code).
 */
export function stripComments(src) {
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
      if (src.startsWith(close, i)) { out += close; i += close.length; stack.pop(); continue; }
      if (c === '\\' && top.hashes === 0) {
        if (n === '(' && top.kind !== "'") { out += '\\('; i += 2; top.depth = 0; continue; }
        out += ' ' + blank(n ?? ''); i += 2; continue;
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
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; }
      i += 2;
      continue;
    }
    // Swift raw strings: #"…"#, ##"…"##, #"""…"""#
    if (c === '#') {
      const m = /^(#+)("""|")/.exec(src.slice(i, i + 12));
      if (m) {
        out += m[0]; i += m[0].length;
        stack.push({ kind: m[2], hashes: m[1].length, depth: -1 });
        continue;
      }
    }
    if (c === '"') {
      const kind = src.startsWith('"""', i) ? '"""' : '"';
      out += kind; i += kind.length;
      stack.push({ kind, hashes: 0, depth: -1 });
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

/** Scan one source file. Returns [{category, symbol, line}]. */
export function scanSource(text) {
  const hits = [];
  const lines = stripComments(text).split('\n');
  lines.forEach((line, idx) => {
    for (const [category, def] of Object.entries(CATEGORIES)) {
      for (const [re, symbol] of def.patterns) {
        if (re.test(line)) hits.push({ category, symbol, line: idx + 1 });
      }
    }
  });
  return hits;
}

function walk(dir, onFile, skip = SKIP_DIRS) {
  const skipped = typeof skip === 'function' ? skip : (name) => skip.has(name);
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!skipped(e.name) && !e.name.endsWith('.xcodeproj') && !e.name.endsWith('.xcworkspace')) stack.push(full); }
      else if (e.isFile()) onFile(full, e.name);
    }
  }
}

/** Read a privacy manifest. Returns {declared} or {error}. */
export function readManifestFile(file) {
  let xml;
  try { xml = fs.readFileSync(file, 'utf8'); } catch (err) { return { error: err.message }; }
  try { return { declared: declaredApis(parsePlist(xml)) }; } catch (err) { return { error: err.message }; }
}

/** Scan a set of directories for API usage and privacy manifests. */
function scanDirs(dirs, { skip = SKIP_DIRS, collectManifests = true } = {}) {
  const usage = new Map(); // category -> [{file, line, symbol}]
  const manifests = [];
  const seen = new Set();
  for (const dir of dirs) {
    walk(dir, (full, name) => {
      if (seen.has(full)) return;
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
      for (const hit of scanSource(text)) {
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

/** String patterns a podspec lists under resources / resource_bundles. */
export function podspecResourcePatterns(file) {
  if (podspecCache.has(file)) return podspecCache.get(file);
  const patterns = [];
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* unreadable */ }
  if (file.endsWith('.json')) {
    const collect = (spec) => {
      if (!spec || typeof spec !== 'object') return;
      for (const key of ['resources', 'resource', 'resource_bundles', 'resource_bundle']) {
        const v = spec[key];
        const add = (x) => { if (typeof x === 'string') patterns.push(x); else if (Array.isArray(x)) x.forEach(add); else if (x && typeof x === 'object') Object.values(x).forEach(add); };
        add(v);
      }
      for (const sub of spec.subspecs ?? []) collect(sub);
      if (spec.ios) collect(spec.ios);
    };
    try { collect(JSON.parse(text)); } catch { /* ignore */ }
  } else {
    const src = text.replace(/#[^\n{]*$/gm, ''); // drop Ruby comments (keep #{} interpolation lines intact)
    const re = /\.resources?(?:_bundles?)?\s*=\s*/g;
    let m;
    while ((m = re.exec(src))) {
      let j = m.index + m[0].length;
      let end;
      if (src[j] === '{' || src[j] === '[') {
        let depth = 0;
        for (end = j; end < src.length; end++) {
          if (src[end] === '{' || src[end] === '[') depth++;
          else if (src[end] === '}' || src[end] === ']') { depth--; if (depth === 0) { end++; break; } }
        }
      } else {
        end = src.indexOf('\n', j);
        if (end === -1) end = src.length;
      }
      for (const s of src.slice(j, end).matchAll(/(["'])((?:\\.|(?!\1).)*)\1/g)) patterns.push(s[2]);
    }
  }
  podspecCache.set(file, patterns);
  return patterns;
}

/** Does this podspec list the manifest file as a resource? */
export function podspecReferences(podspecFile, manifestFile) {
  const rel = path.relative(path.dirname(podspecFile), manifestFile).split(path.sep).join('/');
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

/** Find .podspec files at most `depth` folders below dir. */
function findPodspecs(dir, depth = 2) {
  const found = listPodspecs(dir);
  if (depth === 0) return found;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const e of ents) {
    if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) found.push(...findPodspecs(path.join(dir, e.name), depth - 1));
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

/** Parse EXTERNAL SOURCES from ios/Podfile.lock: [{pod, path?, podspec?}] */
export function parsePodfileLock(text) {
  const out = [];
  const start = text.search(/^EXTERNAL SOURCES:\s*$/m);
  if (start === -1) return out;
  const lines = text.slice(start).split('\n').slice(1);
  let cur = null;
  for (const line of lines) {
    if (/^\S/.test(line)) break; // next top-level section
    let m;
    if ((m = /^ {2}(?:"([^"]+)"|([^\s:][^:]*)):\s*$/.exec(line))) { cur = { pod: m[1] ?? m[2] }; out.push(cur); }
    else if (cur && (m = /^ {4}:(path|podspec):\s*"?([^"]*)"?\s*$/.exec(line))) cur[m[1]] = m[2];
  }
  return out;
}

/** Group pod folders by the npm package (or local folder) they live in. */
function unitsFromPodfileLock(projectDir, lockFile) {
  const iosDir = path.dirname(lockFile);
  const groups = new Map(); // root -> {name, dirs:Set, pods:[]}
  for (const ext of parsePodfileLock(fs.readFileSync(lockFile, 'utf8'))) {
    if (!ext.path) continue; // :podspec sources are downloaded into ios/Pods
    const dir = realpath(path.resolve(iosDir, ext.path));
    if (!dir) continue;
    const root = packageRoot(dir) ?? dir;
    if (!groups.has(root)) groups.set(root, { root, dirs: new Set(), pods: [] });
    const g = groups.get(root);
    g.dirs.add(dir);
    g.pods.push(ext.pod);
  }
  const units = [];
  for (const g of groups.values()) {
    // Drop folders nested inside another listed folder.
    const dirs = [...g.dirs].sort();
    const top = dirs.filter((d) => !dirs.some((o) => o !== d && d.startsWith(o + path.sep)));
    const isPkg = fs.existsSync(path.join(g.root, 'package.json'));
    units.push({ name: isPkg ? pkgLabel(g.root) : `${g.pods[0]} (local pod)`, kind: isPkg ? 'npm' : 'pod', root: g.root, dirs: top });
  }
  return units;
}

function unitsFromNodeModules(projectDir) {
  const units = [];
  for (const dir of listPackages(path.join(projectDir, 'node_modules'))) {
    const specs = findPodspecs(dir, 2);
    if (!specs.length) continue;
    units.push({ name: pkgLabel(dir), kind: 'npm', root: dir, dirs: [dir] });
  }
  return units;
}

// ---------------------------------------------------------------------------
// App manifest discovery

/** Application and extension target names from ios/*.xcodeproj/project.pbxproj. */
export function xcodeTargets(iosDir) {
  const apps = [];
  const extensions = [];
  let ents = [];
  try { ents = fs.readdirSync(iosDir); } catch { return { apps, extensions }; }
  for (const e of ents.filter((x) => x.endsWith('.xcodeproj'))) {
    let text;
    try { text = fs.readFileSync(path.join(iosDir, e, 'project.pbxproj'), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/=\s*\{\s*isa = PBXNativeTarget;([\s\S]*?)\n\s*\};/g)) {
      const body = m[1];
      const name = /\n\s*name = "?([^";\n]+)"?;/.exec(body)?.[1];
      const type = /productType = "([^"]+)"/.exec(body)?.[1] ?? '';
      if (!name) continue;
      if (type === 'com.apple.product-type.application') apps.push(name);
      else if (/extension|watchapp|app-clip/i.test(type)) extensions.push(name);
    }
  }
  return { apps, extensions };
}

function findManifestFiles(dir, depth, rel = '') {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.isFile() && e.name === 'PrivacyInfo.xcprivacy') out.push(path.join(rel, e.name));
    else if (e.isDirectory() && depth > 0 && !APP_SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && e.name !== 'node_modules'
      && !e.name.endsWith('.xcodeproj') && !e.name.endsWith('.xcworkspace')) {
      out.push(...findManifestFiles(path.join(dir, e.name), depth - 1, path.join(rel, e.name)));
    }
  }
  return out;
}

function isExtensionFolder(dir) {
  try { return /<key>NSExtension<\/key>/.test(fs.readFileSync(path.join(dir, 'Info.plist'), 'utf8')); } catch { return false; }
}

function hasAppDelegate(dir) {
  try { return fs.readdirSync(dir).some((f) => /^AppDelegate\.(swift|m|mm)$/.test(f)); } catch { return false; }
}

/** Pick the main app's PrivacyInfo.xcprivacy under ios/ (never an extension's). */
export function pickAppManifest(iosDir) {
  const candidates = findManifestFiles(iosDir, 4);
  if (!candidates.length) return { file: null, skipped: [] };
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
  return { file: usable.length ? path.join(iosDir, usable[0]) : null, skipped: skipped.map((r) => path.join(iosDir, r)) };
}

const DYNAMIC_EXPO_CONFIGS = ['app.config.js', 'app.config.ts', 'app.config.cjs', 'app.config.mjs'];

/** Locate the app's own privacy manifest (or Expo config). */
export function findAppManifest(projectDir, override) {
  if (override) {
    const { declared, error } = readManifestFile(override);
    if (error) throw new Error(`Could not read privacy manifest ${override}: ${error}`);
    return { source: override, declared, notes: [] };
  }
  const notes = [];
  const dynamic = DYNAMIC_EXPO_CONFIGS.find((f) => fs.existsSync(path.join(projectDir, f)));
  const iosDir = path.join(projectDir, 'ios');
  if (fs.existsSync(iosDir)) {
    const { file, skipped } = pickAppManifest(iosDir);
    for (const s of skipped) notes.push(`ignored ${path.relative(projectDir, s)} (app extension, not the main app)`);
    if (file) {
      const { declared, error } = readManifestFile(file);
      return { source: file, declared: declared ?? new Map(), error, notes };
    }
  }
  // Expo: ios.privacyManifests in app.json
  for (const cfg of ['app.json', 'app.config.json']) {
    const f = path.join(projectDir, cfg);
    if (!fs.existsSync(f)) continue;
    const json = readJson(f);
    if (!json) { notes.push(`could not parse ${cfg}`); continue; }
    const pm = (json.expo ?? json).ios?.privacyManifests;
    if (pm) {
      if (dynamic) notes.push(`${dynamic} can change this config and was not evaluated`);
      return { source: `${cfg} (expo.ios.privacyManifests)`, declared: declaredApis(pm), notes };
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
  const units = [];
  const lockFile = path.join(projectDir, 'ios', 'Podfile.lock');
  const useLock = opts.pods !== false && fs.existsSync(lockFile);
  const sources = useLock ? unitsFromPodfileLock(projectDir, lockFile) : unitsFromNodeModules(projectDir);

  for (const u of sources) {
    const { usage, manifests } = scanDirs(u.dirs);
    units.push({ ...u, dir: u.root, usage, manifests });
  }

  const podsDir = path.join(projectDir, 'ios', 'Pods');
  if (opts.pods !== false && fs.existsSync(podsDir)) {
    for (const ent of fs.readdirSync(podsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || PODS_SKIP.has(ent.name) || ent.name.endsWith('.xcodeproj')) continue;
      const dir = path.join(podsDir, ent.name);
      const { usage, manifests } = scanDirs([dir]);
      // CocoaPods only installs the files a pod's spec lists, so a manifest
      // present here was listed by the spec.
      units.push({ name: `${ent.name} (pod)`, kind: 'pod', root: dir, dir, dirs: [dir], usage, manifests, trustManifests: true });
    }
  }

  // The app's own native code in ios/ (AppDelegate, custom modules, extensions).
  const iosDir = path.join(projectDir, 'ios');
  if (fs.existsSync(iosDir)) {
    // Test targets (MyAppTests, MyAppUITests) are not shipped.
    const skip = (name) => SKIP_DIRS.has(name) || APP_SKIP_DIRS.has(name) || /Tests$/.test(name);
    const { usage } = scanDirs([iosDir], { skip, collectManifests: false });
    units.push({ name: 'your app (ios/)', kind: 'app', root: iosDir, dir: iosDir, dirs: [iosDir], usage, manifests: [] });
  }

  return {
    app: findAppManifest(projectDir, opts.manifest),
    units,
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
  const declaring = unit.manifests.filter((m) => m.declared.has(category));
  if (!declaring.length) return { covered: false, problems: [] };
  const problems = new Map(); // message key -> message (grouped per manifest)
  const unbundled = new Map(); // manifest file -> Set(podspec names)
  const rel = (f) => path.relative(projectDir, f);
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
      const specs = owningPodspecs(h.file, unit.root) ?? findPodspecs(unit.root, 2);
      for (const m of declaring) {
        const referenced = specs.some((s) => podspecReferences(s, m.file));
        if (!referenced) {
          if (!unbundled.has(m.file)) unbundled.set(m.file, new Set());
          for (const s of specs) unbundled.get(m.file).add(path.basename(s));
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
  return { covered, problems: [...problems.values()] };
}
