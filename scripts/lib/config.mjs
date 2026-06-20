// config.mjs — load brain.config.yaml and resolve watched roots into concrete sources.
// Dependency-free; uses yaml-lite for parsing.

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './yaml-lite.mjs';

// The ENGINE is this repo: publishable code (scripts/, mcp/, AGENTS.md, specs) PLUS this
// machine's deployment config + cache that never goes public (brain.config.yaml, llm.config.yaml,
// secrets.env, .brainignore, runtime/ — all git-ignored). The VAULT is the owner's KNOWLEDGE
// content: domains/, global/ (index/log/unresolved), activity/, raw/. The vault can live outside
// the engine repo so the engine is shareable and the knowledge (Obsidian-viewable) stays private.
// Resolution order: $BRAIN_VAULT  ->  a git-ignored `.brain-vault` pointer file in the engine
// (one line = the vault path; '#' comments allowed)  ->  the engine dir itself, so a fresh public
// clone still works in place with its bundled example skeleton.
export const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function resolveVault() {
  if (process.env.BRAIN_VAULT) return resolve(expandHome(process.env.BRAIN_VAULT.trim()));
  const pointer = join(ENGINE, '.brain-vault');
  if (existsSync(pointer)) {
    const p = readFileSync(pointer, 'utf8').replace(/#.*$/gm, '').trim();
    if (p) return resolve(expandHome(p));
  }
  return ENGINE;
}

export const VAULT = resolveVault();

// Load KEY=VALUE lines from <engine>/secrets.env into process.env (without overriding existing
// env). The file is git-ignored and matched by .brainignore (*secret*), so its contents never
// enter git or an LLM prompt — it is only ever read here to populate the environment. Secrets are
// per-machine deployment config, so they live with the ENGINE, not the (shareable) knowledge vault.
export function loadSecrets() {
  const p = join(ENGINE, 'secrets.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    if (!(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

export function loadBrainignore() {
  // .brainignore is the shipped secret-protection policy and always lives with the ENGINE, so the
  // ignore list is never silently lost when the vault is relocated. A vault-level .brainignore (only
  // when the vault is separate) is merged on top for per-vault additions.
  const paths = [join(ENGINE, '.brainignore')];
  if (VAULT !== ENGINE) paths.push(join(VAULT, '.brainignore'));
  const out = [];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const t = line.replace(/#.*$/, '').trim();
      if (t) out.push(t);
    }
  }
  return [...new Set(out)];
}

export function expandHome(p) {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

export function loadConfig() {
  const path = process.env.BRAIN_CONFIG || join(ENGINE, 'brain.config.yaml');
  const cfg = parseYaml(readFileSync(path, 'utf8'));
  cfg.identity = cfg.identity || { emails: [] };
  cfg.identity.emails = (cfg.identity.emails || []).map((e) => String(e).toLowerCase());
  cfg.defaults = cfg.defaults || { role: 'develop' };
  cfg.trunk = cfg.trunk || { detect: 'auto', extra: [] };
  cfg.roots = cfg.roots || [];
  return cfg;
}

// Load the swappable LLM seam (llm.config.yaml). Returns the `llm` object with defaults
// filled in. Overridable via LLM_CONFIG env. Mirrors loadConfig() for brain.config.yaml.
export function loadLlmConfig() {
  const path = process.env.LLM_CONFIG || join(ENGINE, 'llm.config.yaml');
  let llm = {};
  try { llm = (parseYaml(readFileSync(path, 'utf8')).llm) || {}; } catch { /* defaults below */ }
  return {
    provider: llm.provider || 'codex',
    model: llm.model || 'sonnet',
    effort: llm.effort || '',
    query_model: llm.query_model || llm.model || 'sonnet',
    query_effort: llm.query_effort || '',
    extract_model: llm.extract_model || 'haiku',
    ...llm,
  };
}

// Watched root directories (expanded, existing) — the opt-in surface the brain may read.
// Used to grant cross-folder read access to the LLM (claude --add-dir) so query/consolidation
// can reach the watched repos/notes that live outside the vault, and ONLY those.
export function watchedRoots(cfg = loadConfig()) {
  return (cfg.roots || [])
    .map((r) => resolve(expandHome(r.path)))
    .filter((p) => existsSync(p));
}

// Walk a directory (bounded depth) collecting dirs that contain a `.git` entry.
function discoverRepos(root, maxDepth = 4) {
  const found = [];
  const SKIP = new Set(['node_modules', '.git', 'dist', '.nuxt', '.output', 'vendor', '.cache']);
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const gitEntry = entries.find((e) => e.name === '.git');
    if (gitEntry) {
      // Only a MAIN working tree has `.git` as a directory. A linked worktree (used to
      // review a colleague's branch) or a submodule has `.git` as a FILE — skip it, so
      // worktree reviews never enter the journal. Either way, don't descend further.
      if (gitEntry.isDirectory()) found.push(dir);
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith('.')) continue;
      walk(join(dir, e.name), depth + 1);
    }
  }
  walk(root, 0);
  return found;
}

// Returns a flat list of git sources: { path, name, domain, role }.
export function resolveGitSources(cfg = loadConfig()) {
  const out = [];
  for (const root of cfg.roots) {
    if (root.type === 'files') continue; // non-git folders handled by scan-files
    const abs = expandHome(root.path);
    if (!existsSync(abs)) continue;
    const role = root.role || cfg.defaults.role || 'develop';
    const domain = root.domain || 'default';
    let repos;
    const isMainRepo = (p) => existsSync(join(p, '.git')) && statSync(join(p, '.git')).isDirectory();
    if (root.auto_discover_repos) repos = discoverRepos(abs);
    else if (isMainRepo(abs)) repos = [abs];
    else repos = discoverRepos(abs); // tolerate a parent without the flag
    for (const r of repos) out.push({ path: r, name: basename(r), domain, role });
  }
  return out;
}

// Returns file sources (non-git folders): { path, domain, include, exclude }.
export function resolveFileSources(cfg = loadConfig()) {
  const out = [];
  for (const root of cfg.roots) {
    if (root.type !== 'files') continue;
    const abs = expandHome(root.path);
    if (!existsSync(abs)) continue;
    out.push({ path: abs, domain: root.domain || 'default', include: root.include || ['**/*'], exclude: root.exclude || [] });
  }
  return out;
}

export function isMine(email, cfg) {
  return cfg.identity.emails.includes(String(email || '').toLowerCase());
}

// Is `absPath` inside a watched root? Returns { domain, root } or null.
// Used by the SessionEnd hook to decide whether a conversation is in scope.
export function domainForPath(absPath, cfg = loadConfig()) {
  if (!absPath) return null;
  const target = resolve(absPath);
  let best = null;
  for (const root of cfg.roots) {
    const abs = resolve(expandHome(root.path));
    if (target === abs || target.startsWith(abs + '/')) {
      // prefer the deepest (most specific) matching root
      if (!best || abs.length > best.absLen) best = { domain: root.domain || 'default', root: abs, absLen: abs.length };
    }
  }
  return best ? { domain: best.domain, root: best.root } : null;
}
