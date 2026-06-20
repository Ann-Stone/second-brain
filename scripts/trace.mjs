#!/usr/bin/env node
// trace.mjs — DETERMINISTIC provenance ("who/when/why changed this").
//
// This is the reproducible evidence layer behind the answer-determinism guarantee
// (AGENTS.md §5): every output here is computed by git and is identical on every run and
// machine. An LLM may narrate this evidence, but must not invent it. Queries LIVE git, so
// it works even for changes the noise filter dropped from the wiki.
//
// Usage:
//   node scripts/trace.mjs --repo <name|path> --file <relpath> --line 42,58
//   node scripts/trace.mjs --repo <name> --file <relpath> --token "refreshToken"
//   node scripts/trace.mjs --repo <name> --file <relpath>            # full file history
//   add --json for machine output, --max N to cap history (default 20)

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { VAULT, loadConfig, resolveGitSources, expandHome } from './lib/config.mjs';

const args = process.argv.slice(2);
function opt(name) { const i = args.indexOf(name); return i !== -1 ? args[i + 1] : null; }
const AS_JSON = args.includes('--json');
const repoArg = opt('--repo');
const file = opt('--file');
const line = opt('--line');
const token = opt('--token');
const MAX = Number(opt('--max') || 20);

if (!repoArg) { console.error('trace: --repo <name|path> is required'); process.exit(2); }

// Resolve repo path from a name (via config) or a direct path.
function resolveRepo(arg) {
  const sources = resolveGitSources(loadConfig());
  const byName = sources.find((s) => s.name === arg);
  if (byName) return byName.path;
  const p = expandHome(arg);
  if (existsSync(join(p, '.git'))) return p;
  return null;
}
const repo = resolveRepo(repoArg);
if (!repo) { console.error(`trace: could not resolve repo "${repoArg}"`); process.exit(2); }

function git(a) {
  try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}
const SEP = '\x1f';
const FMT = `%H${SEP}%an${SEP}%ae${SEP}%ad${SEP}%s`;
function parseLog(out) {
  return out.split('\n').filter(Boolean).map((l) => {
    const [sha, an, ae, ad, s] = l.split(SEP);
    return { sha, author: an, email: ae, date: ad, subject: s };
  });
}

// --- blame (who last touched the line range) ---
function blame(a, b) {
  const out = git(['blame', '--line-porcelain', '-L', `${a},${b}`, '--', file]);
  if (!out) return [];
  const bySha = new Map();
  let cur = null;
  for (const ln of out.split('\n')) {
    const h = ln.match(/^([0-9a-f]{40}) \d+ \d+/);
    if (h) { cur = { sha: h[1] }; continue; }
    if (!cur) continue;
    if (ln.startsWith('author ')) cur.author = ln.slice(7);
    else if (ln.startsWith('author-mail ')) cur.email = ln.slice(12).replace(/[<>]/g, '');
    else if (ln.startsWith('summary ')) cur.summary = ln.slice(8);
    else if (ln.startsWith('author-time ')) cur.time = new Date(Number(ln.slice(12)) * 1000).toISOString().slice(0, 10);
    else if (ln.startsWith('\t')) { if (cur.sha && !bySha.has(cur.sha)) bySha.set(cur.sha, cur); cur = null; }
  }
  return [...bySha.values()];
}

// --- map SHAs to knowledge pages that cite them (commit_refs in frontmatter) ---
function buildCommitIndex() {
  const idx = []; // { ref, page }
  const walk = (dir) => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== 'runtime') walk(p); continue; }
      if (!e.name.endsWith('.md')) continue;
      const txt = readFileSync(p, 'utf8');
      const fm = txt.match(/^---\n([\s\S]*?)\n---/);
      if (!fm) continue;
      const cr = fm[1].match(/commit_refs:\s*\n((?:\s*-\s*[0-9a-fA-F]+.*\n?)*)/);
      if (!cr) continue;
      for (const m of cr[1].matchAll(/-\s*([0-9a-fA-F]{4,40})/g)) idx.push({ ref: m[1].toLowerCase(), page: p.replace(VAULT + '/', '') });
    }
  };
  walk(join(VAULT, 'domains'));
  return idx;
}
function pagesForSha(sha, idx) {
  const s = sha.toLowerCase();
  return idx.filter((e) => s.startsWith(e.ref) || e.ref.startsWith(s)).map((e) => e.page);
}

// --- optional PR lookup (why) ---
function prFor(sha) {
  try {
    const out = execFileSync('gh', ['pr', 'list', '--search', sha, '--state', 'all', '--json', 'number,title,url', '--limit', '3'],
      { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out ? JSON.parse(out) : [];
  } catch { return []; }
}

// ---- run ----
const result = { repo, file, line: line || null, token: token || null };

if (file && line) {
  const [a, b = a] = line.split(',');
  result.blame = blame(a, b);
  result.line_history = parseLog(git(['log', '-L', `${a},${b}:${file}`, '-s', `--format=${FMT}`, '--date=short'])).slice(0, MAX);
}
if (token) {
  const pick = file
    ? git(['log', `-S${token}`, '-s', `--format=${FMT}`, '--date=short', '--', file])
    : git(['log', `-S${token}`, '-s', `--format=${FMT}`, '--date=short']);
  result.pickaxe = parseLog(pick).slice(0, MAX);
}
if (file && !line && !token) {
  result.file_history = parseLog(git(['log', '--follow', '-s', `--format=${FMT}`, '--date=short', '--', file])).slice(0, MAX);
}

// link evidence to knowledge + PRs
const idx = buildCommitIndex();
const allShas = [...new Set([...(result.blame || []), ...(result.line_history || []), ...(result.pickaxe || []), ...(result.file_history || [])].map((c) => c.sha))];
result.knowledge_pages = {};
for (const sha of allShas) { const ps = pagesForSha(sha, idx); if (ps.length) result.knowledge_pages[sha.slice(0, 10)] = ps; }
const introSha = (result.line_history && result.line_history.at(-1) && result.line_history.at(-1).sha)
  || (result.pickaxe && result.pickaxe.at(-1) && result.pickaxe.at(-1).sha)
  || (result.file_history && result.file_history.at(-1) && result.file_history.at(-1).sha);
result.pull_requests = introSha ? prFor(introSha) : [];

if (AS_JSON) { console.log(JSON.stringify(result, null, 2)); process.exit(0); }

// --- human report (the deterministic evidence, no run-timestamp in the body) ---
const line2 = (c) => `  ${c.sha.slice(0, 10)}  ${c.date}  ${c.author.padEnd(16).slice(0, 16)}  ${c.subject}`;
console.log(`# trace: ${repoArg}${file ? ' :: ' + file : ''}${line ? ' @ ' + line : ''}${token ? ' /' + token + '/' : ''}\n`);
if (result.blame) {
  console.log('## who last touched these lines (blame)');
  result.blame.forEach((c) => console.log(`  ${c.sha.slice(0, 10)}  ${c.time}  ${(c.author || '').padEnd(16).slice(0, 16)}  ${c.summary || ''}`));
  console.log('');
}
if (result.line_history) { console.log('## line-range history (oldest last = where it entered)'); result.line_history.forEach((c) => console.log(line2(c))); console.log(''); }
if (result.pickaxe) { console.log(`## pickaxe: commits that added/removed "${token}"`); result.pickaxe.forEach((c) => console.log(line2(c))); console.log(''); }
if (result.file_history) { console.log('## file history (--follow)'); result.file_history.forEach((c) => console.log(line2(c))); console.log(''); }
if (Object.keys(result.knowledge_pages).length) {
  console.log('## linked knowledge pages');
  for (const [sha, pages] of Object.entries(result.knowledge_pages)) console.log(`  ${sha} -> ${pages.join(', ')}`);
  console.log('');
}
if (result.pull_requests.length) { console.log('## pull requests (why)'); result.pull_requests.forEach((p) => console.log(`  #${p.number} ${p.title} ${p.url}`)); }
