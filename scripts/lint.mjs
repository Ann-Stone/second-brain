#!/usr/bin/env node
// lint.mjs — DETERMINISTIC knowledge-lifecycle checks (AGENTS.md §3d). No LLM.
// Contradiction detection (the fuzzy part) is left to the consolidation skill; this
// handles the parts git + the filesystem can decide exactly:
//   - staleness: a page's source file changed since last_verified_at -> needs_review
//   - decay: page unverified > N days (default 180) -> flag (confidence computed on read)
//   - broken [[wikilinks]] -> target id missing
//   - orphans: page not referenced by any index.md or any other page
//
// Usage:
//   node scripts/lint.mjs            # report (writes runtime/lint/latest.json)
//   node scripts/lint.mjs --json     # full JSON to stdout
//   node scripts/lint.mjs --apply    # additionally set status: needs_review on stale pages

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { VAULT, ENGINE, loadConfig, resolveGitSources } from './lib/config.mjs';
import { parseYaml } from './lib/yaml-lite.mjs';

const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const APPLY = args.includes('--apply');
const DECAY_DAYS = 180;

const cfg = loadConfig();
const repoByName = new Map(resolveGitSources(cfg).map((s) => [s.name, s.path]));

// Trunk ref per repo (origin/HEAD), so staleness compares a page's sources against the LATEST
// trunk — not whatever branch happens to be checked out. Pair with a `git fetch` (daily.sh) for
// true-latest. Falls back to '' (= default HEAD) for local-only repos with no origin.
const trunkCache = new Map();
function trunkRef(repoPath) {
  if (trunkCache.has(repoPath)) return trunkCache.get(repoPath);
  let ref = '';
  try { ref = execFileSync('git', ['-C', repoPath, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* no origin/HEAD */ }
  if (!ref) {
    for (const c of ['origin/main', 'origin/master']) {
      try { execFileSync('git', ['-C', repoPath, 'rev-parse', '--verify', '--quiet', c], { stdio: 'ignore' }); ref = c; break; } catch { /* not present */ }
    }
  }
  trunkCache.set(repoPath, ref);
  return ref;
}

// collect knowledge pages (md files with frontmatter id+type)
function collectPages() {
  const pages = [];
  const walk = (dir) => {
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.')) walk(p); continue; }
      if (!e.name.endsWith('.md')) continue;
      const txt = readFileSync(p, 'utf8');
      const fm = txt.match(/^---\n([\s\S]*?)\n---/);
      if (!fm) continue;
      let meta; try { meta = parseYaml(fm[1]); } catch { continue; }
      if (!meta || !meta.id || !meta.type) continue;
      pages.push({ path: p, rel: p.replace(VAULT + '/', ''), meta, body: txt.slice(fm[0].length), raw: txt });
    }
  };
  walk(join(VAULT, 'domains'));
  return pages;
}

function daysSince(dateStr) {
  const t = Date.parse(dateStr);
  if (!t) return null;
  return Math.floor((Date.now() - t) / 86400_000);
}

// did any source file change since last_verified_at?
function staleSources(page) {
  const since = page.meta.last_verified_at;
  if (!since) return [];
  const srcs = page.meta.source_refs || [];
  const changed = [];
  for (const s of srcs) {
    if (!s || s.type !== 'repo_file' || !s.path) continue;
    const [repoName, ...rest] = String(s.path).split('/');
    const repoPath = repoByName.get(repoName);
    if (!repoPath || rest.length === 0) continue;
    const rel = rest.join('/');
    const ref = trunkRef(repoPath);
    try {
      const logArgs = ['-C', repoPath, 'log'];
      if (ref) logArgs.push(ref);
      logArgs.push(`--since=${since}`, '--oneline', '--', rel);
      const out = execFileSync('git', logArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) changed.push({ path: s.path, commits: out.split('\n').length });
    } catch { /* file/repo gone */ }
  }
  return changed;
}

// Are a page's commit_refs still reachable? Feature-branch SHAs get orphaned by rebase /
// force-push (the SHA still exists as an object but no branch contains it) — a stale anchor
// that should be re-anchored to the post-rebase / merge commit on the next consolidation.
function danglingCommits(page) {
  const refs = (page.meta.commit_refs || []).map((r) => String(r).trim()).filter(Boolean);
  const repos = (page.meta.repo_refs || []).map((n) => repoByName.get(n)).filter(Boolean);
  if (!refs.length || !repos.length) return [];
  const out = [];
  for (const sha of refs) {
    let exists = false, reachable = false;
    for (const repo of repos) {
      try { execFileSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', sha + '^{commit}'], { stdio: 'ignore' }); }
      catch { continue; }
      exists = true;
      try {
        const o = execFileSync('git', ['-C', repo, 'branch', '--all', '--contains', sha], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (o) { reachable = true; break; }
      } catch { /* contains failed */ }
    }
    if (!exists) out.push({ sha, state: 'missing' });
    else if (!reachable) out.push({ sha, state: 'dangling' });
  }
  return out;
}

const pages = collectPages();
const idToPage = new Map(pages.map((p) => [p.meta.id, p]));

// index of all [[links]] and index.md references (for orphan detection)
const referenced = new Set();
for (const p of pages) for (const m of p.body.matchAll(/\[\[([^\]]+)\]\]/g)) referenced.add(m[1].trim());
for (const idxRel of ['global/index.md']) {
  const ip = join(VAULT, idxRel);
  if (existsSync(ip)) for (const m of readFileSync(ip, 'utf8').matchAll(/\[\[([^\]]+)\]\]/g)) referenced.add(m[1].trim());
}
// domain indexes
for (const d of (existsSync(join(VAULT, 'domains')) ? readdirSync(join(VAULT, 'domains')) : [])) {
  const ip = join(VAULT, 'domains', d, 'index.md');
  if (existsSync(ip)) for (const m of readFileSync(ip, 'utf8').matchAll(/\[\[([^\]]+)\]\]/g)) referenced.add(m[1].trim());
}

const report = { stale: [], dangling: [], decaying: [], broken_links: [], orphans: [] };

for (const p of pages) {
  const changed = staleSources(p);
  const dangling = danglingCommits(p);
  if (changed.length) report.stale.push({ id: p.meta.id, page: p.rel, changed });
  if (dangling.length) report.dangling.push({ id: p.meta.id, page: p.rel, commits: dangling });
  if ((changed.length || dangling.length) && APPLY && p.meta.status !== 'needs_review') {
    const updated = p.raw.replace(/^(status:\s*).*$/m, `$1needs_review`);
    if (updated !== p.raw) writeFileSync(p.path, updated);
  }
  const age = daysSince(p.meta.last_verified_at);
  if (age !== null && age > DECAY_DAYS) report.decaying.push({ id: p.meta.id, page: p.rel, days_unverified: age, confidence: p.meta.confidence });
  for (const m of p.body.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const target = m[1].trim();
    if (!idToPage.has(target)) report.broken_links.push({ id: p.meta.id, page: p.rel, missing: target });
  }
  if (!referenced.has(p.meta.id)) report.orphans.push({ id: p.meta.id, page: p.rel });
}

if (AS_JSON) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }

mkdirSync(join(ENGINE, 'runtime', 'lint'), { recursive: true });
writeFileSync(join(ENGINE, 'runtime', 'lint', 'latest.json'), JSON.stringify({ generated_at: new Date().toISOString(), ...report }, null, 2));
console.log(`lint: ${pages.length} pages checked`);
console.log(`  stale (source changed):  ${report.stale.length}${APPLY && report.stale.length ? ' (set needs_review)' : ''}`);
console.log(`  dangling commit_refs:    ${report.dangling.length}${APPLY && report.dangling.length ? ' (set needs_review)' : ''}`);
console.log(`  decaying (>${DECAY_DAYS}d):       ${report.decaying.length}`);
console.log(`  broken [[links]]:        ${report.broken_links.length}`);
console.log(`  orphans:                 ${report.orphans.length}`);
for (const s of report.stale) console.log(`   stale: ${s.id} <- ${s.changed.map((c) => c.path).join(', ')}`);
for (const d of report.dangling) console.log(`   dangling: ${d.id} <- ${d.commits.map((c) => c.sha.slice(0, 10) + ':' + c.state).join(', ')}`);
for (const b of report.broken_links) console.log(`   broken link: ${b.id} -> [[${b.missing}]]`);
for (const o of report.orphans) console.log(`   orphan: ${o.id}`);
console.log('  wrote runtime/lint/latest.json');
