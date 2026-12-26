#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPrivacyManifest } from '../src/check.js';
import { printReport, snippet, markdownReport, writeLines } from '../src/report.js';
import { writeMissingCategories } from '../src/write.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));

const HELP = `rn-privacy-manifest-check ${version}
Find which React Native packages use Apple's "required reason" APIs and check
that your app's PrivacyInfo.xcprivacy declares them.

Usage
  npx rn-privacy-manifest-check [project-dir] [options]

Options
  --manifest <file>  Use this PrivacyInfo.xcprivacy instead of auto-detecting
  --no-pods          Don't use ios/Podfile.lock or ios/Pods (scan npm packages
                     with a .podspec, and your ios/ code, only)
  --strict           Also exit 1 when the scan is incomplete: no native package
                     was scanned, or pods in Podfile.lock could not be scanned
  --verbose          Show file and line for every API use
  --snippet          Print XML for the missing categories, ready to paste
                     (with --json: added to the JSON as "snippet")
  --json             Print machine-readable JSON
  --markdown         Print the report as GitHub-flavoured Markdown (for a pull
                     request comment or a job summary). Not with --json
  --write            Add the missing categories to your PrivacyInfo.xcprivacy,
                     with the same reason codes --snippet prints. Nothing else
                     in the file changes. REVIEW THE REASON CODES afterwards.
                     Never creates the file; an unreadable one is left alone
  -v, --version      Print the version
  -h, --help         Show this help

Exit codes
  0  every category in use is declared (or covered by manifests the packages bundle)
  1  a category is missing or relies on an unbundled/invalid package manifest,
     the manifest has invalid reason codes, can't be parsed, or is not in any
     target of the Xcode project; with --strict, also an incomplete scan
  2  usage error (unknown option, --json with --markdown, --manifest without a
     file or pointing at a folder, folder or file not found)
  With --write the exit code describes the project after the file was written.

Run it after \`pod install\` so ios/Pods is included.`;

function parse(argv) {
  const o = { dir: undefined, manifest: undefined, pods: true, strict: false, verbose: false, json: false, markdown: false, write: false, snippet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a === '--json') o.json = true;
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--snippet') o.snippet = true;
    else if (a === '--markdown') o.markdown = true;
    else if (a === '--write') o.write = true;
    else if (a === '--no-pods') o.pods = false;
    else if (a === '--strict') o.strict = true;
    else if (a === '--manifest' || a.startsWith('--manifest=')) {
      const v = a === '--manifest' ? argv[++i] : a.slice(11);
      if (!v || (a === '--manifest' && v.startsWith('--'))) throw new Error('--manifest needs a file: --manifest path/to/PrivacyInfo.xcprivacy');
      o.manifest = v;
    }
    else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else if (!o.dir) o.dir = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  if (o.json && o.markdown) throw new Error('--json and --markdown cannot be used together: pick one output format');
  return o;
}

// The exit code is set, never forced with process.exit(): exiting right after
// a write cuts off output that is still queued (a pipe holds 64 KB on macOS).
function main() {
  let o;
  try { o = parse(process.argv.slice(2)); } catch (err) {
    console.error(`${err.message}\n\nRun rn-privacy-manifest-check --help for usage.`);
    return 2;
  }
  if (o.version) { console.log(version); return 0; }
  if (o.help) { console.log(HELP); return 0; }

  const dir = o.dir ?? process.cwd();
  if (!fs.existsSync(dir)) throw new Error(`Directory not found: ${dir}`);
  if (!fs.existsSync(path.join(dir, 'node_modules')) && !fs.existsSync(path.join(dir, 'ios'))) {
    throw new Error(`${path.resolve(dir)} doesn't look like a React Native project (no node_modules or ios folder)`);
  }
  const check = () => checkPrivacyManifest(dir, { manifest: o.manifest, pods: o.pods, strict: o.strict });
  let result = check();
  let write;
  if (o.write) {
    write = writeMissingCategories(result);
    // The report and the exit code describe the project as it is now.
    if (write.added.length) result = check();
  }
  if (o.json) console.log(JSON.stringify({ ...result, ...(o.snippet ? { snippet: snippet(result) } : {}), ...(write ? { write } : {}) }, null, 2));
  else if (o.markdown) console.log(markdownReport(result, { verbose: o.verbose, snippet: o.snippet, write }));
  else {
    printReport(result, { verbose: o.verbose });
    if (o.snippet) { const s = snippet(result); if (s) console.log(`\n${s}`); }
    if (write) console.log(`\n${writeLines(write).join('\n')}`);
  }
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`rn-privacy-manifest-check: ${err.message}`);
  process.exitCode = 2;
}
