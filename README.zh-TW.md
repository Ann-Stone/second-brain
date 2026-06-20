[English](README.md) · **繁體中文**

# 第二大腦 — 安裝與操作手冊

一個 local-first 的**圖書館員**，管理你電腦裡的 git repo 與筆記。它擷取*什麼改變了、何時、為什麼*（來龍去脈），過濾雜訊，把真正的工作消化成可追溯的知識頁，並以確定性方式回答問題——不是黑箱聊天機器人。

- **Local-first 且可攜** — 知識是純 markdown + YAML frontmatter，存在這個 git repo 裡。`git clone` 到任何裝了 `node` 的機器就能跑。零 npm 依賴。
- **可抽換模型** — LLM 是一層可抽換的接縫（`llm.config.yaml`）；所有持久的部分（git 證據、評分、雜湊、MCP server）都與模型無關。
- **確定性溯源** — 「誰、何時、為什麼」由 git 算出，每次執行結果一致。

> 概念參考：`AGENTS.md`（操作 schema）與兩份 `*_spec.md` 設計文件。本檔是實務操作指南。

---

## 1. 需求

| 需要 | 用途 | 必要？ |
|---|---|---|
| `node`（18+） | 所有腳本 + MCP server | **是** |
| `git` | 擷取 + 溯源 | **是** |
| Claude Code（或其他 agent） | 跑消化 skill／查詢 | **是**（某個 agent） |
| `gh` CLI | `trace` 的 PR 查詢（補「為什麼」） | 選用 |
| `pdftotext`（poppler）、`tesseract`、`faster-whisper` | PDF 文字／圖片 OCR／影音逐字稿 | 選用（多媒體） |

LLM 那一步透過 `llm.config.yaml` 指定的對象執行（預設 `claude-code`——吃 Claude 訂閱、零 API 成本）。

---

## 2. 首次設定

### 2.1 設定要監看什麼 — `brain.config.yaml`
把 `roots` 指向你的 repo，並設定你的 commit email（用來分辨*你的*工作與同事的 review 分支）。用 `git config user.email` 查你的 email。
```yaml
identity:
  emails: [you@work.com, you@personal.com]   # 「這個 commit 是我的嗎？」
roots:
  - path: ~/code/acme
    domain: acme
    role: develop          # develop = 全擷取；follow = 只擷取主線（你只追不開發的 repo）
    auto_discover_repos: true
trunk:
  detect: auto             # 各 repo 的預設分支自動偵測（不寫死名字）
  extra: [dev, "release/*"]
```
`domain` 把相關的 repo 分組；在 `domains/<domain>/domain_manifest.yaml` 描述它們的關係。

### 2.1b 你的知識放哪 — 引擎 vs vault
這個 repo 是**引擎**（可公開的程式碼）。你的**知識**——`domains/`、`global/`、`activity/`——是
**vault**，可以放在這個 repo **之外**，讓你公開引擎、同時把知識留在私有。要使用外部 vault，在 repo 根目錄
寫一個 git-ignored 的 `.brain-vault` 檔（一行＝vault 的絕對路徑），或設定 `$BRAIN_VAULT`；兩者皆無時，vault
預設為這個 repo（in-place 模式）。請把 vault 放在**非 TCC 保護**的家目錄路徑（例如 `~/my-vault`），**不要**放在
`~/Documents`、`~/Desktop`、`~/Downloads` 底下——macOS 會阻擋背景（launchd）程序讀取那些資料夾，會讓排程 bot
與每晚消化失效。（`secrets.env`、`brain.config.yaml` 與 `runtime/` 快取都留在引擎、git-ignored。）

### 2.2（選用）調整 `.brainignore`
大腦**永不讀取**的路徑（密鑰、vendored、產生物）。已附合理預設；需要時加上專案特定的密鑰路徑。

### 2.3 首次擷取（唯讀；不動你的 repo 任何東西）
```bash
node scripts/scan-git.mjs --since-days 30     # 回補 30 天的 git 活動
node scripts/score-journal.mjs                # 套用兩軸雜訊過濾
```
檢視 `runtime/candidates/latest.json`——留下來的工作；review 雜訊已被丟棄。

### 2.4 首次消化（LLM → 知識頁）
在這個資料夾開 Claude Code，執行 skill：
```
use the second-brain-consolidate skill
```
它會讀候選，在 `domains/<d>/knowledge/` 下寫／更新知識頁，然後 lint。
（或非互動式跑整條管線：`bash scripts/daily.sh`。）

### 2.5 查詢
- 在 Claude Code：被提示時核准 `second-brain` MCP server（已附在 `.mcp.json`），然後問像是*「parseToken 為什麼存在？」*或*「auth-sdk 這週改了什麼？」*。
- 直接溯源：`node scripts/trace.mjs --repo auth-sdk --token parseToken`。

### 2.6 確認核心運作正常
快速煙霧測試——每一行都標了預期結果：
```bash
node scripts/scan-git.mjs --since-days 30   # -> "N repos, M new events"（M>0 代表擷取有讀到你的 repo）
node scripts/score-journal.mjs              # -> "K ingest candidates, … dropped"
ls domains/*/knowledge/**/*.md              # -> 消化後至少有一個 .md 知識頁
node scripts/lint.mjs                       # -> "N pages checked … 0 broken links / 0 orphans"
node scripts/trace.mjs --repo <name> --token <symbol>   # -> commit + 連結的知識頁（每次執行都相同）
# 不需任何 client，直接確認 MCP server 會回應：
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node mcp/server.mjs   # -> 一行列出 6 個工具的 JSON
```
若 `scan-git` 回報 0 個事件，見疑難排解（§9）。

要開啟每日自動執行與對話擷取，見 **§6 — 可選自動化**。

### 2.7 機密 — `secrets.env`
所有機密都放在 **`secrets.env`**（已被 git-ignore，且被 `.brainignore` 比對到，所以絕不會進入任何
prompt）。它由 `scripts/lib/config.mjs` 的 `loadSecrets()` 載入環境變數，排程時則由各
`schedule.*.toml` manifest 的 `env_file = "secrets.env"` 載入。從已提交的範本開始：
```bash
cp secrets.env.example secrets.env     # 然後填入真實的值
```

**登記一個新機密**（`secrets-config` skill 的標準流程）：
1. **命名**為 `<SERVICE>_<KEY>`，全大寫底線——例如 `TELEGRAM_BOT_TOKEN`、`OPENAI_API_KEY`。
   `<KEY>` 後綴標示型別（`TOKEN`/`API_KEY`/`URL`/`PASSWORD`/`WEBHOOK_SECRET`）。
2. **把 key（只有名稱、不含值）加進** `secrets.env.example`，再到 `secrets.env` 填真值。兩者要同步
   ——`secrets.env` 裡的每個 key 都必須出現在範本中。
3. **用名稱引用**（`process.env.<KEY>`）——絕不把值寫死在程式碼裡。
4. **儲存層級**維持 Tier 0（`.env`），直到觸發升級條件：≥2 人共用、或 CI 需要、或 repo 轉公開 →
   改成 repo 內加密（sops/git-crypt）；部署到雲端、或需要輪替/稽核 → 改用該雲端的 secrets manager。

**Commit 前的機密掃描（建議）。** 一個已提交的 hook 會擋下含機密的 commit，掃描整個 staged diff
（不只是 `secrets.env`）：
```bash
brew install gitleaks                       # 或 Windows：scoop install gitleaks
git config core.hooksPath scripts/hooks     # 啟用；停用：git config --unset core.hooksPath
```
Hook 位於 `scripts/hooks/pre-commit`；單次略過用 `git commit --no-verify`。

---

## 3. 每日操作

管線是 **擷取 → 評分 → lint → 消化**。

**手動：**
```bash
bash scripts/daily.sh             # 完整執行（確定性管線 + LLM 消化）
bash scripts/daily.sh --no-llm    # 只跑確定性（擷取/評分/lint），不用模型
```
**自動（選用）：** 安裝 schedctl 工作，每天 02:30 執行——見 §6。

執行順序：`scan-git`（git 活動）· `score-journal`（雜訊過濾）· `scan-sessions`（Claude Code 對話，若已裝 hook）· `scan-files`（筆記/文件/媒體，若有設定 `type: files` root）· `lint --apply` · 然後 `second-brain-consolidate` skill 消化留存者。

---

## 4. 查詢與溯源

**對話式**（Claude Code／任何 MCP client）：`search_knowledge`、`read_page`、`list_pages`、`trace_logic`、`get_timeline`、`lint`——見 `mcp/README.md`。

**確定性溯源器**（每次結果相同）：
```bash
node scripts/trace.mjs --repo <name> --file <path> --line 42,58   # 這幾行誰／何時改的
node scripts/trace.mjs --repo <name> --token "refreshToken"        # 某段邏輯何時進來／消失
node scripts/trace.mjs --repo <name> --file <path>                 # 完整檔案歷史
```
它會把找到的 commit 對應到引用該 commit 的知識頁。

---

## 5. 新增知識來源

- **更多 repo** — 在 `brain.config.yaml` 的 `roots:` 下再加一筆（單一 repo，或用 `auto_discover_repos: true` 指一個母資料夾）。
- **筆記／PDF／截圖／錄音** — 加一個非 git 資料夾：
  ```yaml
  - path: ~/Notes/brain-sources
    domain: personal
    type: files
    include: ["**/*.md", "**/*.pdf", "**/*.png", "**/*.mp4"]
  ```
  然後 `node scripts/scan-files.mjs` 用內容雜湊擷取；下次消化時 skill 會做文字抽取／OCR／逐字稿。

---

## 6. 可選自動化（兩個開關）

兩者**預設都關閉**，因為會改你的系統；想要無人值守運作時再裝。兩者皆可還原。

### 開關 1 — 排程（由 [schedctl](https://github.com/Ann-Stone/schedctl) 管理）
排程以 manifest 宣告，用跨平台的 `schedctl` 工具安裝（不必手寫 launchd plist）：
- `schedule.bot.toml` — 常駐的 Telegram bot（long-poll getUpdates）。
- `schedule.consolidate.toml` — 每天 02:30 的每日管線。
```bash
# 0) 先確認管線本身正常：
bash scripts/daily.sh --no-llm                # 應該無錯誤完成
# 1) 安裝兩個工作（產生 launchd agent、載入、註冊）：
schedctl install --manifest schedule.bot.toml
schedctl install --manifest schedule.consolidate.toml
# 2) 確認 + 稽核（也會標出兩個 poller 搶同一個 Telegram token）：
schedctl list
schedctl doctor
```
**立刻強制跑一次：** `launchctl kickstart -k gui/$(id -u)/com.secondbrain.consolidate`
**檢查／log：** `schedctl status com.secondbrain.consolidate`
**移除：** `schedctl uninstall com.secondbrain.consolidate`（或 `schedctl uninstall --all`）

### 開關 2 — 對話擷取（全域 SessionEnd hook）
讓大腦消化你在**監看的 repo 裡**進行的 Claude Code 討論。會編輯 `~/.claude/settings.json`（會先做帶時間戳的備份）。
```bash
node scripts/install-session-hook.mjs --dry     # 0) 預覽實際會做的設定變更
node scripts/install-session-hook.mjs           # 1) 安裝
```
**確認已註冊，並測試它會觸發**（不必真的結束一個 session）：
```bash
grep session-end.mjs ~/.claude/settings.json    # -> hook 指令已存在
# 模擬一個 session 在監看的 repo 內結束（換成你真實的絕對監看路徑）：
echo "{\"session_id\":\"smoke\",\"transcript_path\":\"/dev/null\",\"cwd\":\"$HOME/code/acme/web-app\"}" \
  | node scripts/hooks/session-end.mjs
tail -n 1 runtime/sessions/queue.ndjson          # -> 出現一行標了你的 domain（範圍內入列正常）
```
（這筆 smoke 資料無害——`scan-sessions` 會因為 `/dev/null` 沒有逐字稿而略過它。）
之後，你在監看的 repo 裡真的結束一個 Claude Code session 就會自動入列；下次消化時會被萃取成 `conversations/` 頁。
**移除：** `node scripts/install-session-hook.mjs --remove`

### （選用）即時 git hook
擷取本來就由每日 reflog 掃描覆蓋；這只是讓它即時。Husky 安全（會跳過設定了受版控 `core.hooksPath` 的 repo）：
```bash
scripts/install-hooks.sh            # 安裝到合格的 repo
scripts/install-hooks.sh --remove   # 移除
```

---

## 7. 指令參考

| 指令 | 作用 |
|---|---|
| `node scripts/scan-git.mjs [--since-days N] [--dry] [--only <repo>]` | 擷取 git 活動 → `runtime/journal/` |
| `node scripts/score-journal.mjs [--json] [--repo <name>]` | 兩軸雜訊過濾 → `runtime/candidates/latest.json` |
| `node scripts/scan-sessions.mjs [--json]` | 排隊的對話 → `runtime/session-candidates/latest.json` |
| `node scripts/scan-files.mjs [--json]` | 內容雜湊檔案 → `runtime/file-candidates/latest.json` |
| `node scripts/lint.mjs [--apply] [--json]` | 過期／衰減／壞連結／孤兒 |
| `node scripts/trace.mjs --repo <r> [--file --line --token] [--json]` | 確定性溯源 |
| `bash scripts/daily.sh [--no-llm] [--since-days N]` | 完整每日管線 |
| `node scripts/advisor.mjs [--json] [--notify]` | 擴展顧問——何時該上向量側車/graphify 時通知（`global/roadmap.md`） |
| `node mcp/server.mjs` | MCP 查詢 server（stdio） |

細節：`scripts/README.md`（事件 schema、flag）與 `mcp/README.md`（工具、遠端）。

---

## 8. 遠端存取——從 Telegram／其他機器查詢

vault 可攜：`git clone` 到任何裝了 `node` + 一個 agent 的機器，立即可答（自帶模型）。

### Telegram bot（用你的 ChatGPT 方案——不用 API key）
`scripts/telegram-bot.mjs` 是零依賴 bot。回答引擎預設 **Codex**（`codex exec` 吃你的 ChatGPT 方案；headless `claude -p` 會需要 API 計費），可在 `brain.config.yaml` 的 `telegram.engine` 抽換（`codex` | `claude-code`）。
```bash
codex login                                       # 確認 Codex 已登入（ChatGPT 方案）
export TELEGRAM_BOT_TOKEN=123456:ABC...           # 來自 Telegram @BotFather；不會存進 repo
node scripts/telegram-bot.mjs --selftest          # 檢查引擎 + token 是否就緒
node scripts/telegram-bot.mjs --ask "what is DEC-0001 about?"   # 本地答一題（不經 Telegram）
node scripts/telegram-bot.mjs                     # 跑 bot
```
然後對你的 bot 傳 `/start` → 它回你的 chat id → 把該 id 加進 `brain.config.yaml` 的 `telegram.allowed_chat_ids` → 重啟 bot。之後你就能從 Telegram 問大腦任何事。只回 allowlist 內的對話、引擎唯讀執行、私有碼不離開機器——只有答案出來。

### Claude Code Channels（替代方案，若你的 Claude Code 有的話）
在 vault 裡開啟 Channels 模式跑 Claude Code 並配對一個 Telegram bot；它在本地用 MCP 工具回答。用 `claude --help | grep -i channel` 確認是否可用（不是所有版本/方案都有）。

### 部署到別人的機器
把 vault clone 過去，用他們的 Codex/agent 跑 bot——你遠端查詢；他們的私有碼不離開他們的機器，只有答案出來。

MCP 工具與安全模型見 `mcp/README.md`。

---

## 9. 疑難排解

- **`scan-git` 找到 0 個事件** — 加大窗口（`--since-days 60`）；確認 `identity.emails` 與你實際的 `git config user.email` 相符；確認 `roots` 路徑存在。
- **husky repo** — 正常；擷取用 `git reflog`（唯讀），不受 `core.hooksPath` 影響。不用處理。
- **Claude Code 裡看不到 MCP server** — *在這個資料夾*開 Claude Code 並在提示時核准 `second-brain`，或 `claude mcp add second-brain -- node "$(pwd)/mcp/server.mjs"`。
- **`daily.sh` 顯示「claude CLI not found」** — 確定性產物仍會寫出；在 Claude Code 裡跑 `second-brain-consolidate` skill 完成消化。
- **PDF／圖片／影片沒被抽取** — 安裝 `pdftotext`／`tesseract`／`faster-whisper`，或把 `llm.config.yaml` 換成有視覺能力的 provider。

---

## 10. 運作原理（一段）

`git reflog` + 檔案系統雜湊掃描把活動擷取成每台機器各自的 NDJSON journal（`runtime/`，git 忽略）。確定性評分器丟掉 review 雜訊（你在非主線分支上沒有 commit），並依成熟度為其餘分級。`second-brain-consolidate` skill 把留存者變成釘住 commit/雜湊的 markdown 知識頁，lint 一輪標出過期/衰減/矛盾的知識。查詢先打確定性 git 證據，重用已結晶的頁，所以同一問題每次給同樣答案。所有碰模型的部分都在 `llm.config.yaml` 後面；其餘都是純檔案 + git。完整設計：`AGENTS.md`。
