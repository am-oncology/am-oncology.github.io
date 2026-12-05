#!/usr/bin/env node
/* ============================================================
   check-site.mjs — catches the mistakes that silently break the site.

   No dependencies. From the repo root:
     node scripts/check-site.mjs

   Checks:
     1. Every JSON file the site loads is strict, valid JSON
        (a trailing comma in tools.json blanks the whole index).
     2. tools.json: required fields, unique ids, and every local
        href points at a page that exists.
     3. Every page's local src/href (stylesheets, scripts, links)
        points at a file that exists.
     4. Every page that loads nav.js has a disclaimer linking back
        to index.html.

   Exits non-zero on any error, so it can gate a commit or a CI run.
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const warnings = [];
const rel = (p) => path.relative(ROOT, p) || '.';

/* ---- 1. JSON ------------------------------------------------ */
function lineCol(text, pos) {
  const before = text.slice(0, pos);
  return { line: before.split('\n').length, col: pos - before.lastIndexOf('\n') };
}

function parseJson(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch (e) {
    const comma = /,(\s*[\]}])/.exec(text);
    if (comma) {
      const { line } = lineCol(text, comma.index);
      errors.push(`${rel(file)}: invalid JSON — trailing comma at line ${line} (delete the comma before the closing bracket)`);
    } else {
      const m = /position (\d+)/.exec(e.message);
      const where = m ? (({ line, col }) => ` at line ${line}, col ${col}`)(lineCol(text, +m[1])) : '';
      errors.push(`${rel(file)}: invalid JSON${where} — ${e.message.split('\n')[0].slice(0, 120)}`);
    }
    return null;
  }
}

const jsonFiles = [
  ...fs.readdirSync(path.join(ROOT, 'assets/json')).map((f) => path.join(ROOT, 'assets/json', f)),
  ...['consent-data/catalogue.json', 'consent-data/status.json'].map((f) => path.join(ROOT, f)),
].filter((f) => f.endsWith('.json') && fs.existsSync(f));

const parsed = Object.fromEntries(jsonFiles.map((f) => [rel(f), parseJson(f)]));

/* ---- 2. tools.json ------------------------------------------ */
const isLocal = (href) => !/^([a-z]+:|\/\/|#)/i.test(href);
const fileOf = (href) => decodeURIComponent(href.split(/[?#]/)[0]);

const tools = parsed['assets/json/tools.json'];
if (tools) {
  const seen = new Set();
  for (const sec of tools.sections || []) {
    for (const t of sec.tools || []) {
      const label = `tools.json › ${sec.id} › ${t.id || '(no id)'}`;
      for (const k of ['id', 'name', 'href', 'desc']) {
        if (!t[k]) errors.push(`${label}: missing "${k}"`);
      }
      if (t.id && seen.has(t.id)) errors.push(`${label}: duplicate id`);
      seen.add(t.id);
      if (t.href && isLocal(t.href) && !fs.existsSync(path.join(ROOT, fileOf(t.href)))) {
        errors.push(`${label}: links to ${t.href}, which does not exist (card would be dead)`);
      }
    }
  }
}

/* ---- 3 & 4. Pages ------------------------------------------- */
const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html'));
const listed = new Set(
  (tools?.sections || []).flatMap((s) => s.tools.map((t) => fileOf(t.href)))
);

for (const page of pages) {
  const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
  // \s before the attribute so data-src="…" is not mistaken for src="…";
  // skip values built in JS string concatenation (contain quotes or +).
  const refs = [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    if (!isLocal(ref) || /['+$]/.test(ref)) continue;
    if (ref.startsWith('../')) {
      errors.push(`${page}: "${ref}" climbs above the site root — use a root-relative path`);
      continue;
    }
    const target = path.join(ROOT, fileOf(ref));
    if (!fs.existsSync(target)) errors.push(`${page}: "${ref}" not found`);
  }
  if (page !== 'index.html' && /assets\/js\/nav\.js/.test(html)) {
    if (!/class="disclaimer"[\s\S]*?href="index\.html"/.test(html)) {
      warnings.push(`${page}: no .disclaimer with a link back to index.html`);
    }
  }
  if (page !== 'index.html' && !listed.has(page)) {
    warnings.push(`${page}: not listed in tools.json, so not on the index (fine if deliberate)`);
  }
}

/* ---- GitHub Pages housekeeping ------------------------------ */
if (!fs.existsSync(path.join(ROOT, '.nojekyll'))) {
  warnings.push('.nojekyll is missing — GitHub Pages will run Jekyll over the site');
}

/* ---- Report ------------------------------------------------- */
for (const w of warnings) console.log('warn   ' + w);
for (const e of errors) console.log('ERROR  ' + e);
console.log(errors.length
  ? `\n${errors.length} error(s). Fix these before committing.`
  : `\nOK — ${pages.length} pages, ${jsonFiles.length} JSON files checked.`);
process.exit(errors.length ? 1 : 0);
