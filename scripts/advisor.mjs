#!/usr/bin/env node
// advisor.mjs — scaling advisor. Deterministic, cheap, runs in the daily pipeline. Decides
// whether retrieval is outgrowing pure-agentic search and a vector sidecar or graphify would
// help, and (with --notify) messages the Telegram allowlist with the next step.
// Thresholds + rationale: brain.config.yaml `advisor`, global/roadmap.md. No LLM.
//
// Usage: node scripts/advisor.mjs [--json] [--notify]

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VAULT, ENGINE, loadConfig, resolveGitSources, loadSecrets } from './lib/config.mjs';
import { notify } from './lib/notify.mjs';

loadSecrets(); // so --notify gets TELEGRAM_BOT_TOKEN from secrets.env under the scheduler too
const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const NOTIFY = args.includes('--notify');

const cfg = loadConfig();
const A = Object.assign({
  vector_pages: 150, vector_tokens: 80000, index_lines: 400,
  low_hit_ratio: 0.3, low_hit_window: 50, graphify_repo_files: 5000,
}, cfg.advisor || {});

// --- measure the knowledge corpus ---
function walkMd(dir, acc) {
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!e.name.startsWith('.')) walkMd(p, acc); continue; }
    if (!e.name.endsWith('.md')) continue;
    const txt = readFileSync(p, 'utf8');
    if (/^---\n[\s\S]*?\n---/.test(txt)) { acc.pages++; acc.chars += txt.length; } // only real knowledge pages (frontmatter)
  }
}
const corpus = { pages: 0, chars: 0 };
walkMd(join(VAULT, 'domains'), corpus);
const approxTokens = Math.round(corpus.chars / 4);

// largest index.md (the in-context catalog)
let maxIndexLines = 0;
const indexFiles = [join(VAULT, 'global', 'index.md')];
for (const d of (existsSync(join(VAULT, 'domains')) ? readdirSync(join(VAULT, 'domains')) : [])) indexFiles.push(join(VAULT, 'domains', d, 'index.md'));
for (const f of indexFiles) if (existsSync(f)) maxIndexLines = Math.max(maxIndexLines, readFileSync(f, 'utf8').split('\n').length);

// retrieval-struggle signal from the MCP query log
let lowHitRatio = 0, lowHitN = 0;
const qlog = join(ENGINE, 'runtime', 'query-log.ndjson');
if (existsSync(qlog)) {
  const rows = readFileSync(qlog, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
    .filter((r) => r.tool === 'search_knowledge');
  const recent = rows.slice(-A.low_hit_window);
  lowHitN = recent.length;
  if (recent.length) lowHitRatio = recent.filter((r) => (r.hits || 0) <= 1).length / recent.length;
}

// code scale per watched repo (proxy: count SOURCE-CODE files only, so a config/data-heavy
// repo doesn't falsely trigger graphify — graphify is about code-structure complexity)
const CODE_EXT = /\.(js|jsx|mjs|cjs|ts|tsx|vue|svelte|py|go|rs|java|rb|php|c|cc|cpp|h|hpp|cs|swift|kt|kts|scala|dart)$/i;
const repoFiles = {};
let maxRepoFiles = 0;
for (const s of resolveGitSources(cfg)) {
  try {
    const n = execFileSync('git', ['-C', s.path, 'ls-files'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter((f) => f && CODE_EXT.test(f)).length;
    repoFiles[s.name] = n; if (n > maxRepoFiles) maxRepoFiles = n;
  } catch { /* skip */ }
}

// --- decide ---
function level(value, threshold) { const r = value / threshold; return r >= 1 ? 'recommend' : r >= 0.75 ? 'approaching' : 'ok'; }
const worst = (a, b) => (['ok', 'approaching', 'recommend'].indexOf(a) >= ['ok', 'approaching', 'recommend'].indexOf(b) ? a : b);

const vectorTriggers = [];
let vectorStatus = 'ok';
for (const [label, value, thr] of [
  ['pages', corpus.pages, A.vector_pages],
  ['approx_tokens', approxTokens, A.vector_tokens],
  ['index_lines', maxIndexLines, A.index_lines],
  ['low_hit_ratio', lowHitRatio, A.low_hit_ratio],
]) {
  const lv = level(value, thr);
  vectorStatus = worst(vectorStatus, lv);
  if (lv !== 'ok') vectorTriggers.push(`${label} ${typeof value === 'number' && value % 1 ? value.toFixed(2) : value}/${thr} (${lv})`);
}
const graphifyStatus = level(maxRepoFiles, A.graphify_repo_files);
const graphifyTriggers = graphifyStatus !== 'ok'
  ? [`largest repo ${Object.entries(repoFiles).sort((a, b) => b[1] - a[1])[0]?.join('=') || '-'} files / ${A.graphify_repo_files} (${graphifyStatus})`] : [];

const recommendations = [
  { capability: 'vector-sidecar', status: vectorStatus, triggers: vectorTriggers, next_step: 'Add a vector sidecar (sqlite-vec / LanceDB in runtime/) — see global/roadmap.md §1.' },
  { capability: 'graphify', status: graphifyStatus, triggers: graphifyTriggers, next_step: 'Add graphify for the code-structure layer — see global/roadmap.md §2.' },
];

const out = {
  generated_at: new Date().toISOString(),
  metrics: { pages: corpus.pages, approx_tokens: approxTokens, max_index_lines: maxIndexLines, low_hit_ratio: Number(lowHitRatio.toFixed(2)), low_hit_n: lowHitN, max_repo_files: maxRepoFiles, repo_files: repoFiles },
  recommendations,
};

mkdirSync(join(ENGINE, 'runtime', 'advisor'), { recursive: true });
writeFileSync(join(ENGINE, 'runtime', 'advisor', 'latest.json'), JSON.stringify(out, null, 2));

if (AS_JSON) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }

console.log(`advisor: ${corpus.pages} pages (~${approxTokens} tok), max index ${maxIndexLines} lines, low-hit ${(lowHitRatio * 100).toFixed(0)}% of ${lowHitN}, largest repo ${maxRepoFiles} files`);
for (const r of recommendations) {
  const mark = r.status === 'recommend' ? '⚠️ RECOMMEND' : r.status === 'approaching' ? '~ approaching' : 'ok';
  console.log(`  ${r.capability}: ${mark}${r.triggers.length ? ' [' + r.triggers.join('; ') + ']' : ''}`);
  if (r.status !== 'ok') console.log(`     -> ${r.next_step}`);
}

const toRecommend = recommendations.filter((r) => r.status === 'recommend');
if (NOTIFY && toRecommend.length && (cfg.advisor ? cfg.advisor.notify !== false : true)) {
  const msg = '🧠 Second brain — scaling advisor\n' + toRecommend.map((r) => `• ${r.capability}: threshold crossed\n  ${r.triggers.join('; ')}\n  → ${r.next_step}`).join('\n');
  const res = await notify('info', 'warning', msg, { cfg });
  console.log(`  telegram notify: ${res.sent} sent (${res.reason})`);
}
