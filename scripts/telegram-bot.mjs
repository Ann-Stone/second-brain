#!/usr/bin/env node
// telegram-bot.mjs — query the second brain from Telegram (Path B, provider-agnostic).
//
// A zero-dependency long-polling Telegram bot. Each allowed message is answered by an
// "engine" that reads THIS vault and replies in natural language. The engine is set in
// brain.config.yaml (telegram.engine): `codex` (`codex exec`, uses your ChatGPT plan) or
// `claude-code` (headless `claude -p`, currently draws from your Claude subscription).
// The claude-code engine's query model/effort come from llm.config.yaml
// (query_model / query_effort). The engine reads AGENTS.md + the knowledge pages and can
// run scripts/trace.mjs — same brain, any model.
//
// Setup:
//   1) create a bot with Telegram @BotFather, get its token
//   2) export TELEGRAM_BOT_TOKEN=...        (never stored in the repo)
//   3) add your chat id to telegram.allowed_chat_ids in brain.config.yaml
//      (message the bot /start once to learn your id)
//   4) node scripts/telegram-bot.mjs
//
// Modes:
//   node scripts/telegram-bot.mjs              run the bot (long-poll loop)
//   node scripts/telegram-bot.mjs --ask "Q"    answer one question locally (no Telegram) — for testing
//   node scripts/telegram-bot.mjs --selftest   check token/engine/config readiness

import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { VAULT, ENGINE as ENGINE_DIR, loadConfig, loadLlmConfig, loadSecrets, watchedRoots } from './lib/config.mjs';

loadSecrets(); // populate TELEGRAM_BOT_TOKEN from secrets.env if not already in the env
const args = process.argv.slice(2);
const cfg = loadConfig();
const tgCfg = cfg.telegram || {};
const ENGINE = tgCfg.engine || 'codex';
const llmCfg = loadLlmConfig();
const ALLOW = (tgCfg.allowed_chat_ids || []).map(Number);
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the answer engine (provider-agnostic) ----------
function askBrain(question) {
  const prompt = [
    'You are the second-brain librarian for the local knowledge vault in the current working directory.',
    'Read the operating schema at ' + ENGINE_DIR + '/AGENTS.md. Answer concisely and always cite your sources.',
    '',
    'CODE questions — answer in TWO stages:',
    '  Stage 1 (instant recall): find the crystallized page(s) under domains/ and give their answer',
    '    first, citing page ids (e.g. DEC-2026-001) and commit SHAs.',
    '  Stage 2 (freshness): for each page you used, run',
    '    `node scripts/verify-page.mjs --id <id> --json` (add `--ref <branch>` if the user named a',
    '    branch; the default compares against the latest trunk and git-fetches first WITHOUT touching',
    '    any working tree or branch). If it reports fresh, append "✓ still valid against <target>".',
    '    If it reports drift, briefly re-derive the updated answer from its changed_files/drift_commits',
    '    (use scripts/trace.mjs and read the watched repo granted via --add-dir) and reply',
    '    "↻ code changed since memory — updated: …". verify-page already flagged the page for the daily',
    '    re-derive; do NOT edit pages yourself.',
    '',
    'NON-CODE questions (KOL / knowledge-type notes) — answer in TWO parts:',
    '  1) Per source, attributed: list EVERY relevant source as',
    '     "<KOL> (source: <note/page id>, <date>): <what they said>".',
    '  2) A final synthesized conclusion integrating them, noting which point came from whom.',
    '',
    'If the vault has no page on the topic yet, fall back to reading the watched source repos/notes',
    '(granted via --add-dir) and cite the file paths. Only say it is unavailable if it is in neither',
    'the vault nor the watched sources.',
    '',
    'Question: ' + question,
  ].join('\n');

  if (ENGINE === 'codex') {
    // NOTE: codex's read-only sandbox gates writes/network but still reads ALL files (its sandbox
    // can't be scoped to specific read roots). So codex queries see a wider surface than the
    // claude-code path, which is limited to the watched roots via --add-dir. Dormant fallback.
    const out = join(tmpdir(), `sb-codex-${process.pid}-${Date.now()}.txt`);
    try {
      execFileSync('codex', ['exec', '-C', VAULT, '-s', 'read-only', '-o', out, prompt],
        { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180000 });
    } catch (e) {
      const err = (e.stderr || e.stdout || '').toString();
      if (/refresh_token|Unauthorized|log out and sign in|not logged in/i.test(err))
        return '⚠️ Codex login expired — run `codex login` on the bot host and retry.';
      // fall through: maybe a partial answer was still written
    }
    try { const a = readFileSync(out, 'utf8').trim(); if (a) return a; } catch { /* none */ }
    return '⚠️ the engine produced no answer (check `codex` auth / logs).';
  }

  if (ENGINE === 'claude-code') {
    const claudeArgs = ['-p', prompt, '--permission-mode', 'acceptEdits'];
    if (llmCfg.query_model) claudeArgs.push('--model', llmCfg.query_model);
    if (llmCfg.query_effort) claudeArgs.push('--effort', llmCfg.query_effort);
    // Grant read access to the watched roots (which live outside the vault) so a query can
    // reach un-ingested source — e.g. "explain X in repo Y" before any page exists for it.
    claudeArgs.push('--add-dir', ENGINE_DIR); // so the librarian can read the engine's AGENTS.md schema
    for (const dir of watchedRoots(cfg)) claudeArgs.push('--add-dir', dir);
    try {
      return execFileSync('claude', claudeArgs,
        { cwd: VAULT, encoding: 'utf8', timeout: 180000 }).trim();
    } catch (e) { return '⚠️ claude engine error: ' + (e.stderr || e.message || '').toString().slice(0, 300); }
  }

  return `⚠️ engine '${ENGINE}' is not supported yet (use codex or claude-code).`;
}

// ---------- Telegram API (zero-dep) ----------
function tg(method, params) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(params || {});
    const req = https.request(
      { hostname: 'api.telegram.org', path: `/bot${TOKEN}/${method}`, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); });
    req.on('error', reject);
    req.write(data); req.end();
  });
}
const send = (chatId, text) => tg('sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });

// ---------- modes ----------
async function selftest() {
  const has = (bin) => { try { execFileSync('command', ['-v', bin], { shell: true, stdio: 'ignore' }); return true; } catch { return false; } };
  console.log('engine:               ' + ENGINE);
  if (ENGINE === 'claude-code')
    console.log('query model/effort:   ' + llmCfg.query_model + (llmCfg.query_effort ? ' / ' + llmCfg.query_effort : ''));
  console.log('engine binary present: ' + (ENGINE === 'codex' ? !!(() => { try { execFileSync('codex', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })() : 'n/a'));
  console.log('TELEGRAM_BOT_TOKEN:   ' + (TOKEN ? 'set (' + TOKEN.length + ' chars)' : 'MISSING — export it'));
  console.log('allowed_chat_ids:     ' + (ALLOW.length ? ALLOW.join(', ') : 'none yet (message /start to learn yours)'));
  console.log('vault:                ' + VAULT);
}

async function runBot() {
  if (!TOKEN) { console.error('TELEGRAM_BOT_TOKEN is not set. export it and retry.'); process.exit(1); }
  console.error(`second-brain Telegram bot up (engine=${ENGINE}, allowlist=${ALLOW.length || 'empty'})`);
  let offset = 0;
  for (;;) {
    let r;
    try { r = await tg('getUpdates', { offset, timeout: 30 }); }
    catch (e) { console.error('getUpdates error:', e.message); await sleep(5000); continue; }
    if (!r || !r.ok) { console.error('getUpdates not ok:', JSON.stringify(r)); await sleep(5000); continue; }
    for (const u of r.result) {
      offset = u.update_id + 1;
      const msg = u.message; if (!msg || !msg.text) continue;
      const chatId = msg.chat.id; const text = msg.text.trim();
      if (text === '/start' || text === '/id') {
        console.error(`/start from chat ${chatId}`); // chat id is not secret; lets the operator add it to the allowlist
        await send(chatId, `Your chat id is ${chatId}. Add it to telegram.allowed_chat_ids in brain.config.yaml to enable queries.`);
        continue;
      }
      if (!ALLOW.includes(Number(chatId))) { await send(chatId, 'Not authorized for this brain.'); continue; }
      await send(chatId, '🧠 …consulting the brain');
      let answer; try { answer = askBrain(text); } catch (e) { answer = 'engine error: ' + e.message; }
      await send(chatId, answer);
    }
  }
}

if (args.includes('--selftest')) { selftest(); }
else if (args.includes('--ask')) {
  const q = args.slice(args.indexOf('--ask') + 1).join(' ');
  if (!q) { console.error('usage: --ask "your question"'); process.exit(2); }
  console.log(askBrain(q));
} else { runBot(); }
