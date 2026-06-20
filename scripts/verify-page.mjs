#!/usr/bin/env node
// verify-page.mjs — Stage-2 FRESHNESS check for a knowledge page (AGENTS.md §5).
//
// Stage 1 (instant recall) is a crystallized page returned as-is. Stage 2 asks: is that page
// still true against the LATEST code? This script answers it DETERMINISTICALLY and, crucially,
// WITHOUT a worktree and WITHOUT touching the user's branch:
//   - it reads git object DB only (`git log/diff` against a ref), exactly like trace.mjs;
//   - it `git fetch`es first (updates origin/* remote-tracking refs only — never HEAD or the
//     working tree) so the comparison is against the true latest;
//   - target ref = `--ref <branch>` if given, else the repo trunk (origin/HEAD).
//
// For each repo the page is anchored to, it compares the page's newest commit_ref (the "anchor")
// against the target tip, SCOPED to the files the page depends on (source_refs repo_file paths;
// falling back to the files the anchor commits touched). If those files changed -> drift.
//
// On drift with --apply it marks the page `status: needs_review` and upserts a drift record
// KEYED BY PAGE ID into runtime/drift/pending.json (keyed, not appended -> bounded by page count;
// the daily consolidation re-derives and deletes the key). This is the only write it makes.
//
// Usage:
//   node scripts/verify-page.mjs --id DEC-2026-001 [--ref <branch>] [--json] [--apply] [--no-fetch]

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { VAULT, ENGINE, loadConfig, resolveGitSources } from './lib/config.mjs';
import { parseYaml } from './lib/yaml-lite.mjs';

const args = process.argv.slice(2);
function opt(name) { const i = args.indexOf(name); return i !== -1 ? args[i + 1] : null; }
const AS_JSON = args.includes('--json');
const APPLY = args.includes('--apply');
const NO_FETCH = args.includes('--no-fetch');
const ID = opt('--id');
const REF = opt('--ref');
const MAX = Number(opt('--max') || 20);

function emit(obj) {
  if (AS_JSON) { console.log(JSON.stringify(obj, null, 2)); }
  return obj;
}

if (!ID) {
  if (AS_JSON) emit({ error: 'verify-page: --id <page-id> is required' });
  else console.error('verify-page: --id <page-id> is required');
  process.exit(2);
}

const cfg = loadConfig();
const repoByName = new Map(resolveGitSources(cfg).map((s) => [s.name, s.path]));

// ---------- find the page ----------
function collectPages() {
  const pages = [];
  const walk = (dir) => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== 'runtime') walk(p); continue; }
      if (!e.name.endsWith('.md')) continue;
      const raw = readFileSync(p, 'utf8');
      const fm = raw.match(/^---\n([\s\S]*?)\n---/);
      if (!fm) continue;
      let meta; try { meta = parseYaml(fm[1]); } catch { continue; }
      if (!meta || !meta.id) continue;
      pages.push({ path: p, rel: p.replace(VAULT + '/', ''), meta, raw });
    }
  };
  walk(join(VAULT, 'domains'));
  return pages;
}

const page = collectPages().find((p) => p.meta.id === ID);
if (!page) {
  if (AS_JSON) emit({ id: ID, error: `no page with id ${ID}` });
  else console.error(`verify-page: no page with id ${ID}`);
  process.exit(2);
}

// ---------- git helpers (read-only; bound to a repo path) ----------
function git(repo, a) {
  try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}
function gitOk(repo, a) {
  try { execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' }); return true; } catch { return false; }
}

function trunkRef(repo) {
  const def = git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']); // e.g. origin/master
  if (def) return def;
  for (const c of ['origin/main', 'origin/master', 'main', 'master']) {
    if (gitOk(repo, ['rev-parse', '--verify', '--quiet', c])) return c;
  }
  return 'HEAD';
}

function resolveTarget(repo) {
  if (REF) {
    for (const cand of [`origin/${REF}`, REF]) {
      if (gitOk(repo, ['rev-parse', '--verify', '--quiet', cand])) return cand;
    }
    return REF; // report as-is; the diff below will simply find nothing if it does not resolve
  }
  return trunkRef(repo);
}

function fetchRepo(repo) {
  if (NO_FETCH) return false;
  try {
    execFileSync('git', ['-C', repo, 'fetch', '--quiet', '--no-tags', 'origin'],
      { stdio: 'ignore', timeout: 60000 });
    return true;
  } catch { return false; } // offline -> degrade to local refs
}

// Newest existing commit_ref in this repo (by committer time) = the page's anchor.
function resolveAnchor(repo, refs) {
  let best = null, bestT = -1;
  for (const sha of refs) {
    if (!gitOk(repo, ['rev-parse', '--verify', '--quiet', sha + '^{commit}'])) continue;
    const t = Number(git(repo, ['show', '-s', '--format=%ct', sha]) || 0);
    if (t > bestT) { bestT = t; best = sha; }
  }
  return best;
}

function filesFromSourceRefs(repoName) {
  const out = [];
  for (const s of (page.meta.source_refs || [])) {
    if (!s || s.type !== 'repo_file' || !s.path) continue;
    const [rn, ...rest] = String(s.path).split('/');
    if (rn === repoName && rest.length) out.push(rest.join('/'));
  }
  return out;
}

// Fallback scope when a page has no repo_file source_refs: the files its own commits touched.
function filesFromCommits(repo, refs) {
  const set = new Set();
  for (const sha of refs) {
    if (!gitOk(repo, ['rev-parse', '--verify', '--quiet', sha + '^{commit}'])) continue;
    for (const f of git(repo, ['show', '--name-only', '--format=', sha]).split('\n').map((x) => x.trim()).filter(Boolean)) set.add(f);
  }
  return [...set];
}

const SEP = '\x1f';
const FMT = `%H${SEP}%an${SEP}%ad${SEP}%s`;

function repoDrift(repoName) {
  const repo = repoByName.get(repoName);
  if (!repo) return { repo: repoName, fresh: true, reason: 'repo-not-watched', changed_files: [], drift_commits: [] };

  const refs = (page.meta.commit_refs || []).map((r) => String(r).trim()).filter(Boolean);
  const anchor = resolveAnchor(repo, refs);
  const fetched = fetchRepo(repo);
  const target = resolveTarget(repo);

  if (!anchor) {
    // The anchor commits vanished (rebase/force-push) or the repo has none of them -> the page
    // can no longer be verified deterministically; flag it for review.
    return { repo: repoName, target, fetched, fresh: false, reason: 'no-resolvable-anchor', changed_files: [], drift_commits: [] };
  }

  let files = filesFromSourceRefs(repoName);
  let scope = 'source_refs';
  if (!files.length) { files = filesFromCommits(repo, refs); scope = 'commit-files'; }
  if (!files.length) {
    // Cannot determine which files matter -> do NOT treat generic trunk movement as drift.
    return { repo: repoName, target, fetched, anchor: anchor.slice(0, 12), fresh: true, reason: 'no-files-to-scope', changed_files: [], drift_commits: [] };
  }

  const pathArgs = ['--', ...files];
  const logOut = git(repo, ['log', `--format=${FMT}`, '--date=short', `${anchor}..${target}`, ...pathArgs]);
  const drift_commits = logOut.split('\n').filter(Boolean).map((l) => {
    const [sha, an, ad, s] = l.split(SEP);
    return { sha: sha.slice(0, 12), author: an, date: ad, subject: s };
  }).slice(0, MAX);
  const changed_files = git(repo, ['diff', '--name-only', anchor, target, ...pathArgs])
    .split('\n').map((x) => x.trim()).filter(Boolean).map((f) => `${repoName}/${f}`);

  const fresh = drift_commits.length === 0 && changed_files.length === 0;
  return { repo: repoName, target, fetched, anchor: anchor.slice(0, 12), scope, fresh, changed_files, drift_commits };
}

// ---------- which repos to verify ----------
let repoNames = (page.meta.repo_refs || []).map(String).filter(Boolean);
if (!repoNames.length) {
  const set = new Set();
  for (const s of (page.meta.source_refs || [])) {
    if (s && s.type === 'repo_file' && s.path) set.add(String(s.path).split('/')[0]);
  }
  repoNames = [...set];
}
repoNames = [...new Set(repoNames)];

const repos = repoNames.map(repoDrift);
const fresh = repos.length > 0 && repos.every((r) => r.fresh);
const changed_files = repos.flatMap((r) => r.changed_files || []);
const drift_commits = repos.flatMap((r) => (r.drift_commits || []).map((c) => ({ ...c, repo: r.repo })));

const result = {
  id: ID, ref: REF || null, fresh,
  repos, changed_files, drift_commits,
};

// ---------- --apply: mark needs_review + upsert the keyed drift record ----------
if (APPLY && !fresh) {
  const updated = page.raw.replace(/^(status:\s*).*$/m, `$1needs_review`);
  if (updated !== page.raw) writeFileSync(page.path, updated);

  mkdirSync(join(ENGINE, 'runtime', 'drift'), { recursive: true });
  const driftPath = join(ENGINE, 'runtime', 'drift', 'pending.json');
  let pending = {};
  if (existsSync(driftPath)) { try { pending = JSON.parse(readFileSync(driftPath, 'utf8')); } catch { pending = {}; } }
  pending[ID] = {
    ts: new Date().toISOString(),
    page: page.rel,
    ref: REF || null,
    repos: repos.filter((r) => !r.fresh).map((r) => ({ repo: r.repo, anchor: r.anchor || null, target: r.target || null, reason: r.reason || null })),
    changed_files, drift_commits,
  };
  writeFileSync(driftPath, JSON.stringify(pending, null, 2));
  result.applied = { status: 'needs_review', drift_record: true };
}

if (AS_JSON) { emit(result); process.exit(0); }

// ---------- human report ----------
console.log(`# verify: ${ID}${REF ? '  (ref: ' + REF + ')' : ''}`);
console.log(`fresh: ${fresh ? 'yes — memory matches latest' : 'NO — drift detected'}\n`);
for (const r of repos) {
  const head = `## ${r.repo}  -> ${r.target || '(no target)'}${r.fetched ? '' : '  (no fetch)'}`;
  console.log(head);
  if (r.reason) console.log(`  ${r.fresh ? 'fresh' : 'review'}: ${r.reason}`);
  if (r.changed_files && r.changed_files.length) {
    console.log('  changed files:');
    for (const f of r.changed_files) console.log(`    ${f}`);
  }
  if (r.drift_commits && r.drift_commits.length) {
    console.log('  new commits since anchor (touching these files):');
    for (const c of r.drift_commits) console.log(`    ${c.sha}  ${c.date}  ${(c.author || '').slice(0, 16).padEnd(16)}  ${c.subject}`);
  }
  console.log('');
}
if (APPLY && !fresh) console.log('applied: status=needs_review + drift record upserted (runtime/drift/pending.json)');
