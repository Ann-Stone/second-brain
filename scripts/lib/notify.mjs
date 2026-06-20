// notify.mjs — the platform-neutral notification contract (integration-contract skill).
//
// ONE outbound entry point: notify(target, level, message, context?). All messages flow through
// it — no scattered raw API calls. alert(service, error, context?) is the error-class
// specialization: structured payload + fingerprint dedup + ops routing, delegating the actual
// send to notify(level=error, target=ops).
//
// Today the only wired transport is the Telegram adapter (the brain's single channel). Swapping
// or adding a platform means writing another adapter object of the same shape — the call sites
// and the route map stay unchanged. Credentials are referenced by ENV-VAR NAME
// (TELEGRAM_BOT_TOKEN) per the secrets-config skill, never hardcoded. Zero runtime deps.

import https from 'node:https';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { loadConfig, ENGINE } from './config.mjs';

const LEVEL_PREFIX = { error: '🛑', warning: '⚠️', info: 'ℹ️' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Telegram transport (low-level POST) --------------------------------------------------
function tg(token, method, params) {
  return new Promise((resolve) => {
    const data = JSON.stringify(params || {});
    const req = https.request(
      { hostname: 'api.telegram.org', path: `/bot${token}/${method}`, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } }); });
    req.on('error', () => resolve(null));
    req.write(data); req.end();
  });
}

// ---- Telegram adapter: resolve a route's destinations, render the body, send it ------------
const telegramAdapter = {
  name: 'telegram',
  MAX_LEN: 4000, // Telegram's hard cap is 4096; leave headroom for the level prefix.
  token() { return process.env.TELEGRAM_BOT_TOKEN || ''; },
  // Logical route name -> destination chat ids. Every route resolves to the configured allowlist
  // today; split this when a genuine second destination (e.g. a separate ops channel) appears.
  destinations(_target, cfg) {
    return ((cfg.telegram && cfg.telegram.allowed_chat_ids) || []).map(Number).filter(Boolean);
  },
  render(level, message) {
    const p = LEVEL_PREFIX[level] || '';
    return p ? `${p} ${message}` : String(message ?? '');
  },
  async send(dest, text) {
    const r = await tg(this.token(), 'sendMessage', { chat_id: dest, text });
    return !!(r && r.ok);
  },
};

const adapter = telegramAdapter; // the one wired transport; swap here to change platform.

// Split a body into ordered chunks no longer than max — never truncate silently.
function chunk(message, max) {
  const s = String(message ?? '');
  if (s.length <= max) return [s];
  const out = [];
  for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max));
  return out;
}

// ---- notify(): the single outbound entry point --------------------------------------------
// target: logical route name ('ops' | 'info' | ...). level: 'error' | 'warning' | 'info'.
// context.cfg lets a caller pass an already-loaded config. Returns { sent, reason } and NEVER
// throws — a transport failure must not crash the caller.
export async function notify(target, level, message, context = {}) {
  const cfg = context.cfg || loadConfig();
  if (!adapter.token()) return { sent: 0, reason: 'no TELEGRAM_BOT_TOKEN' };
  const dests = adapter.destinations(target, cfg);
  if (!dests.length) return { sent: 0, reason: 'no telegram.allowed_chat_ids' };

  const parts = chunk(adapter.render(level, message), adapter.MAX_LEN);
  let sent = 0;
  for (const dest of dests) {
    for (const part of parts) {
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {   // retry transient failures
        if (attempt) await sleep(250 * attempt);               // small backoff
        try { ok = await adapter.send(dest, part); } catch { ok = false; }
      }
      if (ok) sent++;
    }
  }
  return { sent, reason: sent ? 'ok' : 'send failed' };
}

// ---- alert(): error-class specialization of notify ----------------------------------------
// Dedups by fingerprint = hash(service + error.type + error.location), persisted in
// runtime/alerts/seen.json (runtime/ is git-ignored) so dedup survives the one-shot daily run.
// First occurrence in the window pages; repeats are suppressed and rolled up into a
// "still firing ×K" note on the next emission after the window closes. Routes to 'ops'/'error'.
const SEEN_PATH = join(ENGINE, 'runtime', 'alerts', 'seen.json');
const ALERT_WINDOW_MS = 6 * 60 * 60 * 1000; // 6h — a nightly failure pages ~once/day, not per step.

function readSeen() {
  try { return JSON.parse(readFileSync(SEEN_PATH, 'utf8')); } catch { return {}; }
}
function writeSeen(seen) {
  try { mkdirSync(dirname(SEEN_PATH), { recursive: true }); writeFileSync(SEEN_PATH, JSON.stringify(seen, null, 2)); }
  catch { /* best-effort: never let alert bookkeeping crash the caller */ }
}

export async function alert(service, error = {}, context = {}) {
  const type = error.type || 'error';
  const location = error.location || '';
  const summary = error.summary || error.message || String(error);
  const fp = createHash('sha1').update(`${service}\0${type}\0${location}`).digest('hex').slice(0, 12);

  const now = context.now || Date.now();
  const seen = readSeen();
  const prev = seen[fp];
  if (prev && now - prev.first_seen < ALERT_WINDOW_MS) {       // inside the window -> suppress
    prev.count = (prev.count || 1) + 1;
    prev.last_seen = now;
    seen[fp] = prev;
    writeSeen(seen);
    return { sent: 0, reason: `suppressed (×${prev.count} within window)` };
  }

  const rolledUp = prev && prev.count > 1 ? ` (was still firing ×${prev.count} in the prior window)` : '';
  seen[fp] = { first_seen: now, last_seen: now, count: 1, service, type, location };
  writeSeen(seen);

  const env = context.environment || process.env.BRAIN_ENV || 'prod';
  const body = [
    `service: ${service}`,
    `when: ${new Date(now).toISOString()}`,
    `env: ${env}`,
    location ? `where: ${location}` : '',
    `error: ${summary}${rolledUp}`,
    `fp: ${fp}`,
  ].filter(Boolean).join('\n');

  return notify('ops', 'error', body, { cfg: context.cfg });
}

// ---- backward-compatible shim -------------------------------------------------------------
// Older callers used notifyTelegram(text, cfg); route them through notify() so nothing breaks.
export async function notifyTelegram(text, cfg = loadConfig()) {
  return notify('info', 'info', text, { cfg });
}
