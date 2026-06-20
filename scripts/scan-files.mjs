#!/usr/bin/env node
// scan-files.mjs — capture for NON-GIT folders (type: files roots). Deterministic; no LLM.
//
// Walks each file root, computes a content hash (SHA-256) + mtime + modality, diffs against a
// stored manifest, and emits added/changed/removed events. This is the provenance anchor for
// docs/images/video (which have no git "fixed line"): a file's timeline is "hash A seen <t> ->
// hash B <t>". Plain text/markdown is extracted inline; binaries are queued with
// needs_extraction for the consolidation skill (PDF text / image OCR+caption / AV transcript).
//
// Writes:
//   runtime/journal/files__<domain>.ndjson      append-only file events
//   runtime/files-manifest/<domain>.json        current {relpath: {sha,mtime,size,modality}}
//   runtime/file-candidates/latest.json         added/changed files needing ingest
//
// Usage: node scripts/scan-files.mjs [--json] [--max-bytes N]

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { ENGINE, loadConfig, resolveFileSources, loadBrainignore } from './lib/config.mjs';
import { matchesAny, matchGlob } from './lib/glob.mjs';

const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const mbIdx = args.indexOf('--max-bytes');
const MAX_BYTES = mbIdx !== -1 ? Number(args[mbIdx + 1]) : 50 * 1024 * 1024; // skip hashing files > 50MB

const cfg = loadConfig();
const fileSources = resolveFileSources(cfg);
const brainignore = loadBrainignore();

const TEXT = new Set(['.md', '.markdown', '.txt', '.rst']);
const DOC = new Set(['.pdf', '.docx', '.doc', '.rtf', '.odt']);
const SHEET = new Set(['.xlsx', '.xls', '.csv', '.tsv']);
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.heic']);
const AV = new Set(['.mp4', '.mov', '.mkv', '.webm', '.mp3', '.wav', '.m4a', '.aac']);
function modalityOf(ext) {
  ext = ext.toLowerCase();
  if (TEXT.has(ext)) return 'text';
  if (DOC.has(ext)) return 'doc';
  if (SHEET.has(ext)) return 'sheet';
  if (IMAGE.has(ext)) return 'image';
  if (AV.has(ext)) return 'av';
  return 'other';
}

function sha256(path, size) {
  if (size > MAX_BYTES) return 'too-large:' + size;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function walk(root, include, exclude) {
  const out = [];
  const rec = (dir) => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = join(dir, e.name);
      const rel = relative(root, abs);
      if (matchesAny(rel, brainignore) || matchesAny(rel, exclude)) continue;
      if (e.isDirectory()) { rec(abs); continue; }
      if (!e.isFile()) continue;
      if (include.length && !include.some((g) => matchGlob(rel, g))) continue;
      out.push({ abs, rel });
    }
  };
  rec(root);
  return out;
}

let totalEvents = 0;
const candidates = [];
const perRoot = [];

for (const src of fileSources) {
  // Two manifests, separating activity from knowledge:
  //  - seen: advances every scan (journal dedup)
  //  - ingested: advanced ONLY by the consolidation skill after it ingests a file, so a
  //    candidate keeps reappearing until it is actually consumed (no lost work).
  const seenPath = join(ENGINE, 'runtime', 'files-manifest', `${src.domain}.json`);
  const ingestedPath = join(ENGINE, 'runtime', 'files-ingested', `${src.domain}.json`);
  const seenPrev = existsSync(seenPath) ? JSON.parse(readFileSync(seenPath, 'utf8')) : {};
  const ingested = existsSync(ingestedPath) ? JSON.parse(readFileSync(ingestedPath, 'utf8')) : {};
  const cur = {};
  const events = [];

  const files = walk(src.path, src.include || ['**/*'], src.exclude || []);
  for (const f of files) {
    const st = statSync(f.abs);
    const modality = modalityOf(extname(f.rel));
    const sha = sha256(f.abs, st.size);
    cur[f.rel] = { sha, mtime: st.mtimeMs, size: st.size, modality };

    const seenBefore = seenPrev[f.rel];
    if (!seenBefore) events.push({ ts: new Date().toISOString(), domain: src.domain, type: 'file', op: 'added', path: f.rel, abs: f.abs, sha, modality, source: 'fs-scan' });
    else if (seenBefore.sha !== sha) events.push({ ts: new Date().toISOString(), domain: src.domain, type: 'file', op: 'changed', path: f.rel, abs: f.abs, sha, prev_sha: seenBefore.sha, modality, source: 'fs-scan' });

    if (ingested[f.rel] !== sha) {
      candidates.push({
        domain: src.domain, path: f.rel, abs: f.abs, sha, modality,
        op: ingested[f.rel] ? 'changed' : 'added', prev_sha: ingested[f.rel] || null,
        needs_extraction: modality !== 'text',
        text: modality === 'text' && st.size < MAX_BYTES ? readFileSync(f.abs, 'utf8') : null,
      });
    }
  }
  for (const rel of Object.keys(seenPrev)) {
    if (!(rel in cur)) events.push({ ts: new Date().toISOString(), domain: src.domain, type: 'file', op: 'removed', path: rel, prev_sha: seenPrev[rel].sha, source: 'fs-scan' });
  }

  totalEvents += events.length;
  perRoot.push({ domain: src.domain, root: src.path, files: files.length, events: events.length });

  if (!AS_JSON) {
    mkdirSync(join(ENGINE, 'runtime', 'files-manifest'), { recursive: true });
    mkdirSync(join(ENGINE, 'runtime', 'journal'), { recursive: true });
    writeFileSync(seenPath, JSON.stringify(cur, null, 2));
    if (events.length) appendFileSync(join(ENGINE, 'runtime', 'journal', `files__${src.domain}.ndjson`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  }
}

const out = { generated_at: new Date().toISOString(), candidates };
if (AS_JSON) { console.log(JSON.stringify({ perRoot, ...out }, null, 2)); process.exit(0); }

mkdirSync(join(ENGINE, 'runtime', 'file-candidates'), { recursive: true });
writeFileSync(join(ENGINE, 'runtime', 'file-candidates', 'latest.json'), JSON.stringify(out, null, 2));
if (fileSources.length === 0) {
  console.log('scan-files: no `type: files` roots configured — nothing to scan.');
  console.log('  wrote runtime/file-candidates/latest.json');
  process.exit(0);
}
console.log(`scan-files: ${fileSources.length} file root(s), ${totalEvents} change event(s), ${candidates.length} ingest candidate(s)`);
for (const r of perRoot) console.log(`  ${r.domain} (${r.root}): ${r.files} files, ${r.events} events`);
const byModality = {};
for (const c of candidates) byModality[c.modality] = (byModality[c.modality] || 0) + 1;
if (candidates.length) console.log('  by modality: ' + JSON.stringify(byModality));
console.log('  wrote runtime/file-candidates/latest.json');
