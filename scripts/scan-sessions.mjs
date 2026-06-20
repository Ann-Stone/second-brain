#!/usr/bin/env node
// scan-sessions.mjs — collect queued Claude Code sessions (from the SessionEnd hook) into
// ingest candidates for the consolidation skill. Deterministic; no LLM. Analogous to
// score-journal.mjs but for conversation transcripts.
//
// Reads runtime/sessions/queue.ndjson, dedupes by session_id (latest wins), drops sessions
// already ingested (runtime/sessions/ingested.json) and ones whose transcript is gone or
// too small, and writes runtime/session-candidates/latest.json with a light preview.
//
// Usage: node scripts/scan-sessions.mjs [--json] [--min-msgs N]

import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE } from './lib/config.mjs';

const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const minIdx = args.indexOf('--min-msgs');
const MIN_MSGS = minIdx !== -1 ? Number(args[minIdx + 1]) : 4;

const SESS_DIR = join(ENGINE, 'runtime', 'sessions');
const QUEUE = join(SESS_DIR, 'queue.ndjson');
const INGESTED = join(SESS_DIR, 'ingested.json');

if (!existsSync(QUEUE)) {
  const empty = { generated_at: new Date().toISOString(), candidates: [] };
  if (AS_JSON) console.log(JSON.stringify(empty, null, 2));
  else console.log('scan-sessions: no queue yet (runtime/sessions/queue.ndjson absent)');
  process.exit(0);
}

const ingested = existsSync(INGESTED) ? new Set(JSON.parse(readFileSync(INGESTED, 'utf8')).ids || []) : new Set();

// dedupe by session_id, latest entry wins
const bySession = new Map();
for (const line of readFileSync(QUEUE, 'utf8').split('\n').filter(Boolean)) {
  let e; try { e = JSON.parse(line); } catch { continue; }
  if (!e.session_id) continue;
  bySession.set(e.session_id, e);
}

// light transcript preview without loading the whole file into the candidate
function preview(tp) {
  try {
    const lines = readFileSync(tp, 'utf8').split('\n').filter(Boolean);
    let msgs = 0, firstUser = '', lastUser = '';
    for (const l of lines) {
      let o; try { o = JSON.parse(l); } catch { continue; }
      const role = o.type || (o.message && o.message.role);
      if (role !== 'user' && role !== 'assistant') continue;
      msgs++;
      if (role === 'user') {
        const c = o.message && o.message.content;
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text || '').join(' ') : '';
        if (text && !firstUser) firstUser = text.slice(0, 160);
        if (text) lastUser = text.slice(0, 160);
      }
    }
    return { msgs, firstUser, lastUser };
  } catch { return null; }
}

const candidates = [];
const skipped = { ingested: 0, missing_transcript: 0, too_small: 0 };

for (const e of bySession.values()) {
  if (ingested.has(e.session_id)) { skipped.ingested++; continue; }
  if (!e.transcript_path || !existsSync(e.transcript_path)) { skipped.missing_transcript++; continue; }
  const pv = preview(e.transcript_path);
  if (!pv || pv.msgs < MIN_MSGS) { skipped.too_small++; continue; }
  candidates.push({
    session_id: e.session_id, domain: e.domain, cwd: e.cwd,
    transcript_path: e.transcript_path, ts: e.ts,
    messages: pv.msgs, first_user: pv.firstUser, last_user: pv.lastUser,
  });
}
candidates.sort((a, b) => b.ts.localeCompare(a.ts));

const out = { generated_at: new Date().toISOString(), candidates, skipped };
if (AS_JSON) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }

mkdirSync(join(ENGINE, 'runtime', 'session-candidates'), { recursive: true });
writeFileSync(join(ENGINE, 'runtime', 'session-candidates', 'latest.json'), JSON.stringify(out, null, 2));
console.log(`scan-sessions: ${candidates.length} conversation candidate(s)  (skipped: ${JSON.stringify(skipped)})`);
for (const c of candidates.slice(0, 10)) console.log(`  ${c.domain}  ${c.messages}msg  ${c.session_id.slice(0, 8)}  "${c.first_user}"`);
console.log('  wrote runtime/session-candidates/latest.json');
