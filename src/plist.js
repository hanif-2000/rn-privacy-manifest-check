// Tiny XML property-list reader — enough for PrivacyInfo.xcprivacy files.

function decode(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Parse an XML plist string into plain JS values. Throws on malformed input. */
export function parsePlist(xml) {
  if (typeof xml === 'string' && xml.startsWith('bplist')) throw new Error('binary plist: convert it with `plutil -convert xml1 <file>` — only XML property lists can be read');
  const cleaned = xml
    .replace(/^\uFEFF/, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, s) => escapeXml(s))
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tokens = [];
  const tokenRe = /<\/?[a-zA-Z]+[^>]*>|[^<]+|</g;
  for (const m of cleaned.matchAll(tokenRe)) {
    if (m[0] === '<') throw new Error(`Malformed XML near: ${cleaned.slice(m.index, m.index + 30).replace(/\s+/g, ' ')}`);
    // Normalise tags: "<string >" / "</string >" / "<true />"
    tokens.push(m[0].startsWith('<') ? m[0].replace(/\s+(?=\/?>)/, '').replace(/^<(\/?)\s*/, '<$1') : m[0]);
  }
  let i = 0;

  const next = () => {
    while (i < tokens.length && !tokens[i].startsWith('<') && tokens[i].trim() === '') i++;
    return tokens[i++];
  };
  const text = (tag) => {
    let out = '';
    while (i < tokens.length && tokens[i] !== `</${tag}>`) {
      if (tokens[i].startsWith('<')) throw new Error(`Expected </${tag}>, got ${tokens[i]}`);
      out += tokens[i++];
    }
    if (i >= tokens.length) throw new Error(`Unclosed <${tag}>`);
    i++; // closing tag
    return decode(out.trim());
  };

  function value(tok) {
    const t = tok?.replace(/\s/g, '');
    switch (t) {
      case '<string>': return text('string');
      case '<string/>': return '';
      case '<integer>': return Number(text('integer'));
      case '<real>': return Number(text('real'));
      case '<date>': return text('date');
      case '<data>': return text('data');
      case '<true/>': return true;
      case '<false/>': return false;
      case '<array/>': return [];
      case '<dict/>': return {};
      case '<array>': {
        const arr = [];
        let tk = next();
        for (; tk && tk.replace(/\s/g, '') !== '</array>'; tk = next()) arr.push(value(tk));
        if (!tk) throw new Error('Unclosed <array>');
        return arr;
      }
      case '<dict>': {
        const obj = {};
        let tk = next();
        for (; tk && tk.replace(/\s/g, '') !== '</dict>'; tk = next()) {
          if (tk.replace(/\s/g, '') !== '<key>') throw new Error(`Expected <key> in plist dict, got ${tk}`);
          const key = text('key');
          obj[key] = value(next());
        }
        if (!tk) throw new Error('Unclosed <dict>');
        return obj;
      }
      default:
        // Keep the message printable: the file may not be text at all.
        throw new Error(`Unsupported plist token: ${String(tok).slice(0, 60).replace(/[^\x20-\x7e]+/g, ' ').trim()}`);
    }
  }

  let tok = next();
  const wrapped = tok?.replace(/\s/g, '').startsWith('<plist');
  if (wrapped) tok = next();
  if (!tok) throw new Error('Empty property list');
  const result = value(tok);
  if (wrapped && next()?.replace(/\s/g, '') !== '</plist>') throw new Error('Expected </plist> after the root value');
  return result;
}

const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Pull the declared categories and reasons out of a privacy manifest object.
 * Throws when the manifest has the wrong shape (NSPrivacyAccessedAPITypes that
 * is not an array of dictionaries), so a broken manifest is not read as empty.
 * With `{root: true}` the manifest itself must be a dictionary.
 * @returns {Map<string, string[]>}
 */
export function declaredApis(manifest, { root = false } = {}) {
  const map = new Map();
  if (root && !isDict(manifest)) throw new Error('the top level of a privacy manifest must be a dictionary (<dict>)');
  const types = manifest?.NSPrivacyAccessedAPITypes;
  if (types === undefined || types === null) return map;
  if (!Array.isArray(types)) throw new Error('NSPrivacyAccessedAPITypes must be an array of dictionaries (<array><dict>…</dict></array>)');
  for (const entry of types) {
    if (!isDict(entry)) throw new Error('every item in NSPrivacyAccessedAPITypes must be a dictionary with NSPrivacyAccessedAPIType and NSPrivacyAccessedAPITypeReasons');
    const type = entry.NSPrivacyAccessedAPIType;
    if (!type) continue;
    const reasons = Array.isArray(entry.NSPrivacyAccessedAPITypeReasons) ? entry.NSPrivacyAccessedAPITypeReasons : [];
    map.set(type, [...(map.get(type) ?? []), ...reasons]);
  }
  return map;
}
