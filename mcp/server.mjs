#!/usr/bin/env node
// server.mjs — the second brain's provider-neutral MCP server (stdio, JSON-RPC 2.0).
//
// Exposes the brain's READ/QUERY surface so ANY MCP client (Claude Code, Cursor, Codex,
// Gemini CLI, opencode) can drive it with its own model — the brain ships no model. This is
// the BYO-model integration surface for Phase 4 (remote/portable). Hand-rolled, zero-dep, so
// it runs anywhere `node` exists.
//
// Tools: search_knowledge, read_page, list_pages, trace_logic, get_timeline, lint,
// verify_freshness.
// All read-only EXCEPT verify_freshness, which makes one bounded write on drift (sets a page's
// status to needs_review and upserts a keyed drift record under runtime/ — never a page rewrite
// or commit). Diagnostics go to stderr; stdout is the JSON-RPC channel only.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { VAULT, ENGINE } from '../scripts/lib/config.mjs';
import { parseYaml } from '../scripts/lib/yaml-lite.mjs';

// ---------- knowledge helpers ----------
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
      if (!meta || !meta.id) continue;
      pages.push({ path: p, rel: p.replace(VAULT + '/', ''), meta, body: txt.slice(fm[0].length) });
    }
  };
  walk(join(VAULT, 'domains'));
  return pages;
}

function searchKnowledge(query, limit = 8) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const scored = [];
  for (const p of collectPages()) {
    const hay = (p.meta.title + ' ' + (p.meta.tags || []).join(' ') + ' ' + p.meta.id + ' ' + p.body).toLowerCase();
    let score = 0;
    for (const t of terms) {
      if ((p.meta.title || '').toLowerCase().includes(t)) score += 5;
      if ((p.meta.id || '').toLowerCase().includes(t)) score += 4;
      if ((p.meta.tags || []).join(' ').toLowerCase().includes(t)) score += 3;
      const m = hay.split(t).length - 1;
      score += Math.min(m, 5);
    }
    if (score > 0) {
      const idx = p.body.toLowerCase().indexOf(terms[0]);
      const snippet = idx >= 0 ? p.body.slice(Math.max(0, idx - 60), idx + 120).replace(/\s+/g, ' ').trim() : (p.body.slice(0, 160).replace(/\s+/g, ' ').trim());
      scored.push({ id: p.meta.id, title: p.meta.title, type: p.meta.type, domain: p.meta.domain, status: p.meta.status, confidence: p.meta.confidence, kol: p.meta.kol || p.meta.author || null, path: p.rel, score, snippet });
    }
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

function readPage(id) {
  const p = collectPages().find((x) => x.meta.id === id);
  if (!p) return { error: `no page with id ${id}` };
  return { id, path: p.rel, frontmatter: p.meta, body: p.body.trim() };
}

function listPages({ domain, type } = {}) {
  return collectPages()
    .filter((p) => (!domain || p.meta.domain === domain) && (!type || p.meta.type === type))
    .map((p) => ({ id: p.meta.id, title: p.meta.title, type: p.meta.type, domain: p.meta.domain, status: p.meta.status, confidence: p.meta.confidence, kol: p.meta.kol || p.meta.author || null, path: p.rel }));
}

function getTimeline({ domain, repo, since, limit = 40 } = {}) {
  const dir = join(ENGINE, 'runtime', 'journal');
  if (!existsSync(dir)) return [];
  const sinceTs = since ? Date.parse(since) : 0;
  let events = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.ndjson'))) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean)) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (domain && e.domain !== domain) continue;
      if (repo && e.repo !== repo) continue;
      if (sinceTs && Date.parse(e.ts) < sinceTs) continue;
      events.push(e);
    }
  }
  return events.sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, limit);
}

function traceLogic({ repo, file, line, token, max }) {
  const a = ['scripts/trace.mjs', '--repo', repo, '--json'];
  if (file) a.push('--file', file);
  if (line) a.push('--line', String(line));
  if (token) a.push('--token', token);
  if (max) a.push('--max', String(max));
  try { return JSON.parse(execFileSync('node', a, { cwd: ENGINE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); }
  catch (e) { return { error: 'trace failed: ' + (e.stderr || e.message) }; }
}

function runLint() {
  try { return JSON.parse(execFileSync('node', ['scripts/lint.mjs', '--json'], { cwd: ENGINE, encoding: 'utf8' })); }
  catch (e) { return { error: 'lint failed: ' + (e.message) }; }
}

// Stage-2 freshness check (AGENTS.md §5): compare a page's anchor against the latest trunk (or
// a given branch) and, on drift, mark needs_review + record it for the daily re-derive. Read-only
// git (no worktree, no branch impact); the only write is the bounded needs_review/drift record.
function verifyFreshness({ id, ref }) {
  const a = ['scripts/verify-page.mjs', '--id', id, '--json', '--apply'];
  if (ref) a.push('--ref', ref);
  try { return JSON.parse(execFileSync('node', a, { cwd: ENGINE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); }
  catch (e) { return { error: 'verify failed: ' + (e.stderr || e.message) }; }
}

// ---------- tool registry ----------
const TOOLS = [
  { name: 'search_knowledge', description: 'Search the brain\'s knowledge pages (topics/entities/decisions/troubleshooting/conversations) by keywords. Returns ranked pages with snippets.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] }, run: (a) => searchKnowledge(a.query, a.limit) },
  { name: 'read_page', description: 'Read a knowledge page by its id (e.g. DEC-0001, ENT-example-module). Returns frontmatter + body.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, run: (a) => readPage(a.id) },
  { name: 'list_pages', description: 'List knowledge pages, optionally filtered by domain and/or type.', inputSchema: { type: 'object', properties: { domain: { type: 'string' }, type: { type: 'string' } } }, run: (a) => listPages(a) },
  { name: 'trace_logic', description: 'Deterministic provenance for code: who/when/why a line or token changed. Runs git blame / log -L / pickaxe / --follow and maps commits to knowledge pages. Provide repo and one of file(+line) or token.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, file: { type: 'string' }, line: { type: 'string' }, token: { type: 'string' }, max: { type: 'number' } }, required: ['repo'] }, run: (a) => traceLogic(a) },
  { name: 'get_timeline', description: 'Recent captured git/file activity (what changed, when), optionally filtered by domain/repo/since (ISO date).', inputSchema: { type: 'object', properties: { domain: { type: 'string' }, repo: { type: 'string' }, since: { type: 'string' }, limit: { type: 'number' } } }, run: (a) => getTimeline(a) },
  { name: 'lint', description: 'Run the deterministic knowledge-base health check (staleness, decay, broken links, orphans).', inputSchema: { type: 'object', properties: {} }, run: () => runLint() },
  { name: 'verify_freshness', description: 'Stage-2 freshness check for a knowledge page: fetches + compares its anchored commits against the latest trunk (or a given branch) and reports drift (changed files + new commits). Read-only git, no worktree, never touches your branch. On drift it marks the page needs_review and records it for the daily re-derive. Call this after returning a cached page for a code question.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, ref: { type: 'string' } }, required: ['id'] }, run: (a) => verifyFreshness(a) },
];

// ---------- JSON-RPC stdio loop ----------
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function fail(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }

function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'second-brain', version: '0.1.0' },
      instructions: 'Read/query surface over a local-first second-brain knowledge vault. Prefer search_knowledge then read_page; use trace_logic for code provenance; get_timeline for recent activity.',
    });
  } else if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    /* no response */
  } else if (method === 'ping') {
    reply(id, {});
  } else if (method === 'tools/list') {
    reply(id, { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
  } else if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === (params && params.name));
    if (!tool) return fail(id, -32602, `unknown tool: ${params && params.name}`);
    try {
      const out = tool.run(params.arguments || {});
      // log search queries + hit counts so the scaling advisor can detect struggling retrieval
      if (tool.name === 'search_knowledge') {
        try {
          mkdirSync(join(ENGINE, 'runtime'), { recursive: true });
          appendFileSync(join(ENGINE, 'runtime', 'query-log.ndjson'),
            JSON.stringify({ ts: new Date().toISOString(), tool: 'search_knowledge', query: (params.arguments || {}).query || '', hits: Array.isArray(out) ? out.length : 0 }) + '\n');
        } catch { /* logging is best-effort */ }
      }
      reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
    } catch (e) {
      reply(id, { content: [{ type: 'text', text: 'error: ' + e.message }], isError: true });
    }
  } else if (id !== undefined) {
    fail(id, -32601, `method not found: ${method}`);
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    try { handle(msg); } catch (e) { console.error('handler error:', e.message); }
  }
});
process.stdin.on('end', () => process.exit(0));
console.error('second-brain MCP server ready (stdio)');
