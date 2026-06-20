#!/usr/bin/env node
// install-session-hook.mjs — register (or remove) the SessionEnd hook that queues
// in-scope Claude Code conversations for the second brain.
//
// The hook is installed GLOBALLY (~/.claude/settings.json) on purpose: your real work
// sessions run inside the watched repos, not in the vault, so the hook must see every
// session and self-filter by cwd. This edits your global Claude Code settings — it makes a
// timestamped backup first and is reversible with --remove.
//
// Usage:
//   node scripts/install-session-hook.mjs           # install
//   node scripts/install-session-hook.mjs --remove  # uninstall
//   node scripts/install-session-hook.mjs --dry     # show the resulting settings, write nothing

import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { VAULT } from './lib/config.mjs';

const args = process.argv.slice(2);
const REMOVE = args.includes('--remove');
const DRY = args.includes('--dry');

const settingsPath = join(homedir(), '.claude', 'settings.json');
const hookCmd = `node "${join(VAULT, 'scripts', 'hooks', 'session-end.mjs')}"`;

let settings = {};
if (existsSync(settingsPath)) {
  try { settings = JSON.parse(readFileSync(settingsPath, 'utf8')); }
  catch (e) { console.error(`Cannot parse ${settingsPath}: ${e.message}. Aborting.`); process.exit(1); }
}

settings.hooks = settings.hooks || {};
const list = Array.isArray(settings.hooks.SessionEnd) ? settings.hooks.SessionEnd : [];

const isOurs = (entry) => JSON.stringify(entry).includes('session-end.mjs');
const cleaned = list.filter((e) => !isOurs(e));

if (!REMOVE) {
  cleaned.push({ matcher: '*', hooks: [{ type: 'command', command: hookCmd }] });
}
settings.hooks.SessionEnd = cleaned;
if (settings.hooks.SessionEnd.length === 0) delete settings.hooks.SessionEnd;

const out = JSON.stringify(settings, null, 2) + '\n';

if (DRY) { console.log(out); process.exit(0); }

mkdirSync(join(homedir(), '.claude'), { recursive: true });
if (existsSync(settingsPath)) {
  const bak = settingsPath + '.bak.' + new Date().toISOString().replace(/[:.]/g, '-');
  copyFileSync(settingsPath, bak);
  console.log('backed up existing settings -> ' + bak);
}
writeFileSync(settingsPath, out);
console.log((REMOVE ? 'removed' : 'installed') + ' SessionEnd hook in ' + settingsPath);
console.log(REMOVE ? '' : '  command: ' + hookCmd);
