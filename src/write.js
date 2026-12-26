// --write: add the missing categories to an existing PrivacyInfo.xcprivacy.
// The file is edited as text: bytes are only inserted, so everything that was
// there (other keys, comments, indentation, line endings) stays as it was.

import fs from 'node:fs';
import path from 'node:path';
import { CATEGORIES } from './apis.js';
import { parsePlist, declaredApis } from './plist.js';

const TYPES_KEY = 'NSPrivacyAccessedAPITypes';

/** The categories `--snippet` prints and `--write` adds: [{category, reasons: [suggested code]}]. */
export function missingEntries(result) {
  return result.categories
    .filter((c) => (c.status === 'missing' || c.status === 'package-manifest') && CATEGORIES[c.category])
    .map((c) => ({ category: c.category, reasons: [CATEGORIES[c.category].suggested] }));
}

/** Tags of an XML plist with their positions. Comments, CDATA, <?xml?> and <!DOCTYPE> are skipped. */
function tags(xml) {
  const out = [];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z]+)[^>]*?(\/?)>/g;
  for (const m of xml.matchAll(re)) {
    if (!m[2]) continue;
    out.push({ name: m[2], close: m[1] === '/', self: m[3] === '/', start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Index of the tag that closes the element opened at tags[i]. */
function closing(list, i) {
  if (list[i].self) return i;
  let depth = 0;
  for (let k = i; k < list.length; k++) {
    if (list[k].self) continue;
    depth += list[k].close ? -1 : 1;
    if (depth === 0) return k;
  }
  return -1;
}

/**
 * Where the entries go. Returns {mode, tag, keyIndent?} or throws:
 *   'into-array'    before the </array> of NSPrivacyAccessedAPITypes
 *   'empty-array'   NSPrivacyAccessedAPITypes is <array/>
 *   'new-key'       no such key: before the root </dict>
 *   'empty-root'    the root is <dict/>
 */
function locate(xml) {
  const list = tags(xml);
  let i = 0;
  if (list[i]?.name === 'plist' && !list[i].close) i++;
  const root = list[i];
  if (!root || root.name !== 'dict' || root.close) throw new Error('the top level of the manifest is not a <dict>');
  if (root.self) return { mode: 'empty-root', tag: root };
  const rootEnd = closing(list, i);
  if (rootEnd === -1) throw new Error('the top-level <dict> is not closed');
  let found = null;
  let firstKey = null;
  for (let k = i + 1; k < rootEnd;) {
    const key = list[k];
    const keyEnd = closing(list, k);
    if (key.name !== 'key' || key.close || key.self || keyEnd !== k + 1) throw new Error('the top-level <dict> could not be read key by key');
    firstKey ??= key;
    const value = k + 2;
    const valueEnd = closing(list, value);
    if (value >= rootEnd || valueEnd === -1 || valueEnd >= rootEnd) throw new Error('the top-level <dict> could not be read key by key');
    if (xml.slice(key.end, list[keyEnd].start).trim() === TYPES_KEY) {
      if (found) throw new Error(`${TYPES_KEY} appears twice in the manifest`);
      if (list[value].name !== 'array') throw new Error(`${TYPES_KEY} is not an <array>`);
      found = list[value].self ? { mode: 'empty-array', tag: list[value] } : { mode: 'into-array', tag: list[valueEnd], open: list[value], first: valueEnd > value + 1 ? list[value + 1] : null };
    }
    k = valueEnd + 1;
  }
  return found ?? { mode: 'new-key', tag: list[rootEnd], firstKey };
}

/** The whitespace before a tag when the tag is the first thing on its line, else null. */
function indentOf(xml, pos) {
  const lineStart = Math.max(xml.lastIndexOf('\n', pos - 1), xml.lastIndexOf('\r', pos - 1)) + 1;
  const lead = xml.slice(lineStart, pos);
  return /^[ \t]*$/.test(lead) ? lead : null;
}

/** One indentation step, as the file uses it: the difference between two nested tags, else a tab. */
function indentUnit(outer, inner) {
  if (outer !== null && inner !== null && inner.length > outer.length && inner.startsWith(outer)) return inner.slice(outer.length);
  return '\t';
}

function entryLines(entries, indent, unit) {
  const lines = [];
  for (const e of entries) {
    lines.push(`${indent}<dict>`,
      `${indent}${unit}<key>NSPrivacyAccessedAPIType</key>`,
      `${indent}${unit}<string>${e.category}</string>`,
      `${indent}${unit}<key>NSPrivacyAccessedAPITypeReasons</key>`,
      `${indent}${unit}<array>`,
      ...e.reasons.map((r) => `${indent}${unit}${unit}<string>${r}</string>`),
      `${indent}${unit}</array>`,
      `${indent}</dict>`);
  }
  return lines;
}

const compact = (entries) => entries.map((e) => `<dict><key>NSPrivacyAccessedAPIType</key><string>${e.category}</string>`
  + `<key>NSPrivacyAccessedAPITypeReasons</key><array>${e.reasons.map((r) => `<string>${r}</string>`).join('')}</array></dict>`).join('');

/**
 * The manifest text with the entries added. Only inserts text (an empty
 * `<array/>` or `<dict/>` is opened up); nothing else changes. Throws when the
 * manifest can't be edited safely.
 */
export function addEntriesToManifest(xml, entries) {
  if (!entries.length) return xml;
  if (xml.startsWith('bplist')) throw new Error('binary plist: convert it with `plutil -convert xml1 <file>` first');
  const before = parsePlist(xml);
  const declaredBefore = declaredApis(before, { root: true });
  for (const e of entries) if (declaredBefore.has(e.category)) throw new Error(`${e.category} is already declared`);
  const eol = xml.includes('\r\n') ? '\r\n' : '\n';
  const at = locate(xml);
  const { tag } = at;
  const base = indentOf(xml, tag.start);
  let out;
  if (at.mode === 'into-array') {
    if (base === null) out = xml.slice(0, tag.start) + compact(entries) + xml.slice(tag.start);
    else {
      const first = at.first ? indentOf(xml, at.first.start) : null;
      const indent = first ?? `${base}\t`;
      const lineStart = tag.start - base.length;
      out = xml.slice(0, lineStart) + entryLines(entries, indent, indentUnit(base, indent)).join(eol) + eol + xml.slice(lineStart);
    }
  } else if (at.mode === 'empty-array') {
    if (base === null) out = `${xml.slice(0, tag.start)}<array>${compact(entries)}</array>${xml.slice(tag.end)}`;
    else out = xml.slice(0, tag.start) + ['<array>', ...entryLines(entries, `${base}\t`, '\t'), `${base}</array>`].join(eol) + xml.slice(tag.end);
  } else if (at.mode === 'new-key') {
    if (base === null) out = `${xml.slice(0, tag.start)}<key>${TYPES_KEY}</key><array>${compact(entries)}</array>${xml.slice(tag.start)}`;
    else {
      const keyIndent = at.firstKey ? indentOf(xml, at.firstKey.start) : null;
      const k = keyIndent ?? `${base}\t`;
      const unit = indentUnit(base, k);
      const lineStart = tag.start - base.length;
      out = xml.slice(0, lineStart) + [`${k}<key>${TYPES_KEY}</key>`, `${k}<array>`, ...entryLines(entries, k + unit, unit), `${k}</array>`].join(eol) + eol + xml.slice(lineStart);
    }
  } else {
    const b = base ?? '';
    out = xml.slice(0, tag.start) + ['<dict>', `${b}\t<key>${TYPES_KEY}</key>`, `${b}\t<array>`, ...entryLines(entries, `${b}\t\t`, '\t'), `${b}\t</array>`, `${b}</dict>`].join(eol) + xml.slice(tag.end);
  }

  // Check the result before anyone writes it: the same manifest, plus exactly the new entries.
  const after = parsePlist(out);
  const declaredAfter = declaredApis(after, { root: true });
  const expected = new Map(declaredBefore);
  for (const e of entries) expected.set(e.category, e.reasons);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const rest = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== TYPES_KEY));
  const oldTypes = before[TYPES_KEY] ?? [];
  if (!same([...declaredAfter], [...expected]) || !same(rest(after), rest(before)) || !same(after[TYPES_KEY].slice(0, oldTypes.length), oldTypes)
    || after[TYPES_KEY].length !== oldTypes.length + entries.length) {
    throw new Error('the manifest has a layout this tool cannot edit safely');
  }
  return out;
}

/**
 * Add the missing categories of a check result to the app's PrivacyInfo.xcprivacy.
 * Returns {file, added, error?}. Never throws; on any doubt nothing is written.
 */
export function writeMissingCategories(result) {
  const entries = missingEntries(result);
  const none = (error, file = null) => ({ file, added: [], ...(error ? { error } : {}) });
  if (!entries.length) return none(null, typeof result.manifest === 'string' && /\.xcprivacy$/i.test(result.manifest) ? result.manifest : null);
  if (!result.manifest) return none('no PrivacyInfo.xcprivacy was found, and --write does not create one — add the file in Xcode (File > New > File > App Privacy), add it to the app target, then run --write again (or paste the --snippet output)');
  let file = path.isAbsolute(result.manifest) ? result.manifest : path.resolve(result.manifest);
  let stat;
  try { file = fs.realpathSync(file); stat = fs.statSync(file); } catch { stat = null; }
  if (!stat?.isFile()) return none(`the manifest comes from ${result.manifest}, not from a PrivacyInfo.xcprivacy file — add the categories there yourself (see --snippet)`);
  if (result.manifestError) return none(`the manifest could not be read (${result.manifestError}) — fix it first`, file);
  try {
    const buf = fs.readFileSync(file);
    const xml = buf.toString('utf8');
    if (!Buffer.from(xml, 'utf8').equals(buf)) throw new Error('the file is not UTF-8 text');
    const out = addEntriesToManifest(xml, entries);
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
    try {
      fs.writeFileSync(tmp, out, { mode: stat.mode });
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ }
      throw err;
    }
    return { file, added: entries };
  } catch (err) {
    return none(err.message, file);
  }
}
