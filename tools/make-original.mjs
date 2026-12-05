/**
 * Build an exact local copy of the observed the observed Clean page page.
 *
 * Authorized by the site owner (user statement, 2026-12-05). The only change is
 * removal of the domain-lock script so the page can run from localhost; the main
 * application script is copied byte-for-byte.
 *
 * Usage: node tools/make-original.mjs [path-to-downloaded-page.html]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcPath = process.argv[2] || 'C:/Users/Payal/AppData/Local/Temp/opencode/clean-re-scripts/page.html';
const outDir = path.join(root, 'original');
fs.mkdirSync(outDir, { recursive: true });

let html = fs.readFileSync(srcPath, 'utf8');
const originalBytes = Buffer.byteLength(html);

// Remove the 2844-byte obfuscated domain-lock <script> (the only modification).
const re = /<script(?<attrs>[^>]*)>(?<body>[\s\S]*?)<\/script>/g;
let removed = false;
html = html.replace(re, (full, ...rest) => {
  const groups = rest[rest.length - 1];
  if (!removed && groups && groups.body && groups.body.length === 2844 &&
      groups.attrs.trim() === '') {
    removed = true;
    return '';
  }
  return full;
});
if (!removed) throw new Error('domain-lock script not found — refusing partial copy');

const outFile = path.join(outDir, 'index.html');
fs.writeFileSync(outFile, html, { encoding: 'utf8' });

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
console.log(JSON.stringify({
  source: srcPath,
  sourceBytes: originalBytes,
  outputBytes: Buffer.byteLength(html),
  removedBytes: originalBytes - Buffer.byteLength(html),
  domainLockRemoved: removed,
  mainScriptSha256: sha('C:/Users/Payal/AppData/Local/Temp/opencode/clean-re-scripts/script3.js'),
  outputSha256: sha(outFile),
}, null, 2));
