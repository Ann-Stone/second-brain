# mcp/ — the brain's query surface (provider-neutral)

`server.mjs` is a zero-dependency MCP server (stdio, JSON-RPC 2.0) exposing the second
brain's **read/query** tools. Any MCP client drives it with **its own** model — the brain
ships no model. This is the portable, BYO-model integration surface (Phase 4).

## Tools (all read-only)
| tool | purpose |
|---|---|
| `search_knowledge` | keyword search over knowledge pages → ranked hits + snippets |
| `read_page` | full page (frontmatter + body) by id, e.g. `DEC-2026-001` |
| `list_pages` | list pages, filter by `domain` / `type` |
| `trace_logic` | deterministic code provenance (blame / log -L / pickaxe / --follow) + linked pages |
| `get_timeline` | recent captured git/file activity (what changed, when) |
| `lint` | knowledge-base health (staleness, decay, broken links, orphans) |

## Connect

**Claude Code** — the project ships `.mcp.json`; open Claude Code in the vault and approve
the `second-brain` server when prompted. Or register explicitly:
```
claude mcp add second-brain -- node "$(pwd)/mcp/server.mjs"
```

**Any other MCP client** (Cursor, Codex, Gemini CLI, opencode, …) — add a stdio server:
```
command: node    args: ["/abs/path/to/second-brain/mcp/server.mjs"]
```

**Quick manual check** (no client):
```
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node mcp/server.mjs
```

## Remote access (query the brain from another machine / your phone)

The knowledge store is portable: `git clone` the vault onto a machine and the MCP server +
the `second-brain-consolidate` skill work immediately (it carries no model — bring your own).

- **Telegram bot** (recommended): `scripts/telegram-bot.mjs` answers Telegram messages using
  this vault. Default engine is **Codex** (`codex exec` — ChatGPT plan, no API key); swappable
  via `telegram.engine`. See README §8.
- **Thin headless**: `codex exec -C <vault> -s read-only "<question>"` (or `claude -p` if you
  have API access) for a one-shot answer — wire it behind any bot/API you like.
- **Claude Code Channels** (if your Claude Code has it): run Claude Code in the vault with
  Channels and pair a Telegram bot; it answers locally using these MCP tools. Check with
  `claude --help | grep -i channel`.
- **Deploy on someone else's machine**: clone the vault there, run the bot with their
  Codex/agent; you interact remotely. Their private code never leaves their box — only the
  conversational answer does.

## Security
- All tools are **read-only**; the server runs **locally over stdio** (no network listener).
- `.brainignore` keeps secrets out of anything the brain reads; the tools surface
  summaries/paths/SHAs, not secret-bearing file bodies.
- Before exposing over a network (a real remote MCP endpoint), put it behind auth
  (OAuth 2.1 / a bearer token) and TLS — out of scope for the local-first MVP.
