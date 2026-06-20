#!/usr/bin/env node
// score-journal.mjs — group captured events into branch sessions and apply the two-axis
// noise filter (see AGENTS.md §4). Deterministic; no LLM. Output = ingest candidates.
//
//   Axis 1 (ownership)  -> include / drop : did one of identity.emails commit in the session?
//   Axis 2 (maturity)   -> confidence tier: is the work on a trunk branch?
//
// Default rule: a session with ZERO mine-commits on a non-trunk branch is DROPPED (review
// noise). Sessions with my commits are kept; trunk pulls/merges are kept as upstream digests.
// role: follow repos keep ONLY trunk sessions.
//
// Usage:
//   node scripts/score-journal.mjs               # summarize + write runtime/candidates/latest.json
//   node scripts/score-journal.mjs --json        # print full candidate JSON to stdout
//   node scripts/score-journal.mjs --repo <name> # limit to one repo

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE, loadConfig, resolveGitSources } from './lib/config.mjs';

const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const repoIdx = args.indexOf('--repo');
const ONLY_REPO = repoIdx !== -1 ? args[repoIdx + 1] : null;

const cfg = loadConfig();
const sources = resolveGitSources(cfg);
const srcByKey = new Map(sources.map((s) => [`${s.domain}__${s.name}`, s]));
const JOURNAL_DIR = join(ENGINE, 'runtime', 'journal');
const INGESTED_PATH = join(ENGINE, 'runtime', 'candidates', 'ingested.json');
const ingestedKeys = existsSync(INGESTED_PATH)
  ? new Set((JSON.parse(readFileSync(INGESTED_PATH, 'utf8')).items || []).map((item) => item.key).filter(Boolean))
  : new Set();

function candidateKey(rec) {
  const shas = (rec.commits || []).map((c) => c.sha).join(',');
  return [rec.domain, rec.repo, rec.branch, rec.start || '', rec.end || '', shas].join('|');
}

function trunkNames(repoPath) {
  const names = new Set();
  try {
    const def = execFileSync('git', ['-C', repoPath, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (def) names.add(def.replace(/^origin\//, ''));
  } catch { /* no origin/HEAD */ }
  for (const ex of (cfg.trunk && cfg.trunk.extra) || []) {
    if (!String(ex).includes('*')) names.add(String(ex));
  }
  // sensible fallbacks
  if (names.size === 0) { names.add('main'); names.add('master'); }
  return names;
}

// Build branch sessions from a time-ordered event list.
function buildSessions(events) {
  const sessions = [];
  let cur = { branch: null, events: [], start: null, end: null };
  const close = () => { if (cur.branch !== null || cur.events.length) sessions.push(cur); };
  for (const ev of events) {
    if (ev.type === 'checkout') {
      if (cur.branch === null && cur.events.length) cur.branch = ev.from || '(initial)';
      close();
      cur = { branch: ev.to || '(detached)', events: [], start: ev.ts, end: ev.ts };
    } else {
      if (cur.start === null) cur.start = ev.ts;
      cur.end = ev.ts;
      cur.events.push(ev);
    }
  }
  if (cur.branch === null && cur.events.length) cur.branch = '(initial)';
  close();
  return sessions;
}

function scoreSession(s, trunk, role) {
  const commits = s.events.filter((e) => e.type === 'commit');
  const mine = commits.filter((e) => e.mine);
  const isTrunk = trunk.has(s.branch);
  const hasUpstream = s.events.some((e) => e.type === 'pull' || e.type === 'merge');
  const onTrunkWork = mine.some((c) => c.on_trunk) || isTrunk;

  if (role === 'follow' && !isTrunk) {
    return { decision: 'drop', reason: 'follow-role:non-trunk', mine: mine.length };
  }
  if (mine.length > 0) {
    return {
      decision: 'keep', kind: 'own-work',
      tier: onTrunkWork ? 'canonical' : 'working',
      mine: mine.length, subjects: mine.map((c) => c.subject).filter(Boolean),
    };
  }
  if (isTrunk && hasUpstream) {
    return { decision: 'keep', kind: 'upstream-digest', tier: 'canonical', mine: 0 };
  }
  if (commits.length === 0 && !hasUpstream) {
    return { decision: 'drop', reason: 'trivial:no-commits', mine: 0 };
  }
  return { decision: 'drop', reason: 'review-noise:non-trunk-no-mine-commits', mine: 0 };
}

const candidates = [];
const dropped = [];
const perRepo = [];
let alreadyIngested = 0;

let files = existsSync(JOURNAL_DIR) ? readdirSync(JOURNAL_DIR).filter((f) => f.endsWith('.ndjson')) : [];
if (ONLY_REPO) files = files.filter((f) => f.includes(ONLY_REPO));

for (const file of files) {
  const key = file.replace(/\.ndjson$/, '');
  const src = srcByKey.get(key);
  if (!src) continue;
  const events = readFileSync(join(JOURNAL_DIR, file), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .sort((a, b) => a.ts.localeCompare(b.ts));
  const trunk = trunkNames(src.path);
  const sessions = buildSessions(events);
  let kept = 0, drop = 0;
  for (const s of sessions) {
    const verdict = scoreSession(s, trunk, src.role);
    const rec = {
      domain: src.domain, repo: src.name, branch: s.branch,
      start: s.start, end: s.end,
      commits: s.events.filter((e) => e.type === 'commit').map((c) => ({ sha: c.sha, mine: c.mine, on_trunk: c.on_trunk, subject: c.subject })),
      ...verdict,
    };
    rec.key = candidateKey(rec);
    if (verdict.decision === 'keep') {
      if (ingestedKeys.has(rec.key)) { alreadyIngested++; continue; }
      candidates.push(rec); kept++;
    } else { dropped.push(rec); drop++; }
  }
  perRepo.push({ repo: key, sessions: sessions.length, kept, dropped: drop });
}

if (AS_JSON) {
  console.log(JSON.stringify({ candidates, dropped }, null, 2));
} else {
  mkdirSync(join(ENGINE, 'runtime', 'candidates'), { recursive: true });
  writeFileSync(join(ENGINE, 'runtime', 'candidates', 'latest.json'), JSON.stringify({ generated_at: new Date().toISOString(), candidates, dropped }, null, 2));
  console.log('score-journal: ' + candidates.length + ' ingest candidates, ' + dropped.length + ' dropped\n');
  for (const r of perRepo) console.log(`  ${r.repo}: ${r.sessions} sessions -> ${r.kept} keep / ${r.dropped} drop`);
  const dropReasons = {};
  for (const d of dropped) dropReasons[d.reason] = (dropReasons[d.reason] || 0) + 1;
  if (Object.keys(dropReasons).length) console.log('\n  drop reasons: ' + JSON.stringify(dropReasons));
  const tiers = {};
  for (const c of candidates) tiers[c.kind + ':' + (c.tier || '-')] = (tiers[c.kind + ':' + (c.tier || '-')] || 0) + 1;
  if (Object.keys(tiers).length) console.log('  keep kinds: ' + JSON.stringify(tiers));
  if (alreadyIngested) console.log('  already ingested: ' + alreadyIngested);
  console.log('\n  wrote runtime/candidates/latest.json');
}
