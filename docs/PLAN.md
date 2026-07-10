# token-guard 実装計画

> 作成日: 2026-07-10 / 対象: `git@github.com:fideguch/token-guard.git`
> ステータス: 調査完了 → 実装

---

## 0. 前提の訂正（調査で判明した事実）

依頼のステップ1で「まず使って調べて」と指定された次のスキルは、**このマシンに存在しない**。

`context-budget` / `harness-audit` / `skill-health` / `prompt-optimize` / `rules-distill` / `fewer-permission-prompts` / `update-config`

`~/.claude/skills/`、`~/.claude/plugins/` の全域を検索して 0 件。実在する近縁は以下の 5 つで、これらを実際に読んで棚卸しした。

| 実在する artifact | 種別 | カバー範囲 |
|---|---|---|
| `health` | skill | プロジェクト設定の 6 層監査（CLAUDE.md→rules→skills→hooks→subagents→verifiers） |
| `skill-stocktake` | skill | 全スキルの品質採点、`results.json` に `evaluated_at` を保存 |
| `strategic-compact` | skill | `/compact` の提案タイミング |
| `harness-optimizer` | agent | ハーネス構成の信頼性・コスト分析 |
| `skill-health-check.sh` | SessionStart hook | シンボリックリンク断裂・未コミット検出 |

**(B) 申告 vs 実行の突き合わせを行うものは 1 つも存在しない。** ここが token-guard の存在理由。

---

## 1. 最重要の発見: 既存の強制フックが 3 本とも「不発」

`~/.claude/settings.json` に登録済みの PreToolUse フック 3 本は、ツール引数を
`process.env.TOOL_INPUT` から読もうとしている。**Claude Code は stdin の JSON で渡す。**
この環境変数はセットされない。

| フック | イベント | 実際の挙動 |
|---|---|---|
| `forge-ace-dispatch-guard.js` | PreToolUse: `Agent` | `description` が常に空 → どのゲートにもマッチせず → **常に exit 0（素通り）** |
| `gatekeeper-pre-edit-guard.js` | PreToolUse: `Edit\|Write` | `file_path` が常に空 → `/src/` 判定が常に偽 → **常に exit 0（素通り）** |
| `pm-pipeline-guard.js` | PreToolUse: `Write` | `file_path` が常に空 → guarded files に該当せず → **常に exit 0（素通り）** |

実行して証明した（`hooks` を非侵襲コピーし、実 stdin と env の両方を与えて比較）。

```
実 stdin を渡す        → 出力なし、exit 0  （ブロックしない）
TOOL_INPUT env を渡す  → {"decision":"block",...}  （ブロックする）
```

対照的に `bochi-feedback-capture.sh` は `jq -r '.tool_input.file_path'` と stdin を正しく読んでおり、
`fable-stop-gate.sh` は Stop で `{"decision":"block"}` + exit 0 という正しいブロック形式を使っている。

**含意**: 「forge_ace / gatekeeper を実行したフリ」が起きたのは、それを止めるはずのフックが
一度も発火していなかったから。テキスト自己申告を信用しない仕組みが本当に無かった。
token-guard はこれを直す前提で作る（ただし他人のファイルは書き換えず、正しい実装を別建てで提供する）。

---

## 2. 実測ベースライン

`bin/tg fixed-cost` の出力。トークンは概算（CJK 1.2 chars/token + Latin 4 chars/token）。
最初に `wc -c` で測ったバイト数（48,189）は日本語を 3 倍に数えていたため誤り。文字数で測り直した。

| 指標 | 実測値 | 備考 |
|---|---|---|
| 常時ロード（`CLAUDE.md` + `rules/README.md` + `rules/common/*.md`） | 39,725 chars ≒ **12,179 tokens** | 言語別 `rules/<lang>/` はロードされない（system prompt 実測と一致） |
| スキル説明 145 件 | 24,674 chars ≒ **6,499 tokens** | frontmatter `description` の総和 |
| **セッション固定費 合計** | **≒ 18,678 tokens** | 何もしなくても毎回払う |
| 最大の単独犯 | `rules/common/mcp-selection.md` **1,873 tokens** | GA4/Google Ads の設定手順。全プロジェクトの全セッションに常駐 |
| 次点 | `rules/README.md` 1,351 / `team-pipeline.md` 1,206 / `tool-call-parse-recovery.md` 1,145 | いずれも参照ドキュメントで、常駐の必要は薄い |
| SKILL.md 500 行超 | **38 / 145 件** | `pm-ad-analysis` は 378 行で自主上限 400 を遵守 |

### 元の問題リストの検証結果

| # | 主張 | 判定 | 根拠 |
|---|---|---|---|
| 1 | fabricate 事例が memory にある | **CONFIRMED（かつ原因を特定）** | §1 のとおり止めるフックが不発だった |
| 2 | ペースト劇場 | CONFIRMED（設計対象） | 検出ロジックを実装 |
| 3 | `last_skill_review.md` が無く cadence が不明 | **PARTIAL — 訂正** | ファイルは存在する。ただし `bochi-data/memory/` ではなく `~/.claude/projects/<slug>/memory/` にあり、日付は `2026-03-27`＝**105 日前**。`team-pipeline.md` は `memory/last_skill_review.md` という「何からの相対か未定義」なパスを参照しており、cadence は死んでいる |
| 4 | 行数上限は `pm-ad-analysis` だけ | CONFIRMED | 38/145 が 500 行超 |
| 5 | `my_pm_tools` の常時ロード 110 行 | CONFIRMED（677 行） | — |
| 6 | `pm-data-analysis` にモード分岐なし | CONFIRMED（640 行） | — |
| 7 | `planner` に Light モードなし | CONFIRMED | — |
| 8 | `_archive/` が起動時に 1,066 語常駐 | **REFUTED** | `~/.claude/skills` 配下に archive ディレクトリは 0 個（`tg fixed-cost` で再現可能）。真の固定費は上表の 18,678 tokens で、その最大要因は `mcp-selection.md` |

---

## 3. 設計

### 3.1 責務（5 機能）

| ID | 機能 | 実装手段 |
|---|---|---|
| **A** | 入口ゲート（Light/Standard/Full 宣言、既定は Light） | `UserPromptSubmit` hook が `additionalContext` を 1 セッション 1 回だけ注入 |
| **B** | 事後監査（申告 vs 実 tool call） | `Stop` hook が `transcript_path` を機械的に集計し、完了断定フレーズと突き合わせ |
| **C** | ペースト劇場検出 | 同上（ターン数 × コード変更 0 × スキル起動 0 の結合条件） |
| **D** | SKILL.md 行数上限 + レビュー cadence | `bin/tg skill-budget` / `bin/tg cadence`（実在する ledger を作る） |
| **E** | 固定費棚卸し | `bin/tg fixed-cost` + `SessionStart` hook（日次キャッシュ、閾値超過時のみ注入） |

### 3.2 重量クラス（既定を Light に反転させる）

| クラス | 条件 | 走らせるもの |
|---|---|---|
| **Light**（既定） | ≤2 ファイル、実行時リスクなし、docs/typo/config | 直接実装。forge_ace / gatekeeper / team-pipeline は**スキップ**。planner は L1 のみ |
| **Standard** | 3–10 ファイル、既存コード改修、UI なし | forge_ace Standard（Writer→Guardian→Overseer→PM-Admin） |
| **Full** | 新規プロダクト / UI 変更 / 横断的変更 / >10 ファイル | forge_ace Full + gatekeeper 5 ゲート + team-pipeline |

**エスカレーションには理由の明示を要求する。** 現状の「迷ったら重い方」を「迷ったら軽い方＋理由付きで上げる」に反転させるのが最大のレバレッジ。

### 3.3 検出ロジック（偽陽性対策が肝）

実データで確認済み: あるプロジェクトの transcript は `forge_ace|gatekeeper` を本文で **736 行**言及しつつ、
実 `Skill` 呼び出しは **32 回**。単純な「言及 vs 実行」比較は使い物にならない。

したがって claim は**完了断定形のみ**にマッチさせる。

- 日本語: `forge_ace を実行しました` / `gatekeeper 完了` / `✅ forge_ace` / `4エージェントを起動しました`
- 英語: `ran forge_ace` / `invoked gatekeeper` / `dispatched 4 agents`
- **除外**: 計画形（`します` `する予定` `しましょう` `will` `plan to` `should`）、引用行（`>`）、コードフェンス内

判定:

| verdict | 条件 |
|---|---|
| `FABRICATED_SKILL` | スキル X の完了を断定 かつ セッション全体での `Skill(X)` 実呼び出し == 0 |
| `AGENT_UNDERCOUNT` | 「N エージェント起動」と断定 かつ 実 `Agent` tool_use < N |
| `PASTE_THEATER` | ユーザーターン ≥4 かつ 編集 0 かつ Agent 0 かつ Skill 0 かつ assistant 本文 ≥ 3,000 chars |

> 当初 6,000 chars と書いたが、79 本の実 transcript で該当 0 件だった（＝アラームが永久に鳴らない）。
> 3,000 chars で 1 件（1.3%）。実装は `lib/config.mjs` が SSOT であり、この表はそれに合わせて訂正済み。

承認ゲートは **1 タスク 1 回を推奨**（`references/weight-classes.md`）だが、
`EXCESS_APPROVAL_GATES` の警告は実測で高コストと分かった **3 回以上**で鳴らす。
推奨値と警告閾値は意図的にずらしてある（助言は厳しく、警告は確実な場合だけ）。

ground truth は **transcript**（ledger とズレない）。ledger は交差検証用。食い違ったら `max()` を採り、
冤罪より見逃しを選ぶ。

### 3.4 安全設計（既存フックとの衝突回避）

| イベント | 既存の登録 | token-guard | 衝突回避 |
|---|---|---|---|
| PreToolUse `Agent` | `forge-ace-dispatch-guard.js`（不発） | 記録のみ | **常に exit 0、deny を出さない** |
| Stop `*` | 5 本（うち `fable-stop-gate.sh` はブロックする） | 監査 | 既定 `warn`。`enforce` 時のみブロックし、**独自カウンタで上限 2 回**。`stop_hook_active` には依存しない |
| SessionStart `*` | 4 本 | 固定費棚卸し | ブロック不可。日次キャッシュで < 300ms |
| UserPromptSubmit | なし | 入口ゲート | 注入のみ、ブロックしない |

- 状態は `~/.claude/token-guard/` 配下のみに書く。他人の state file には触れない。
- 全フックは **fail-open**。`jq` / `node` が無ければ黙って exit 0。ユーザーのセッションを絶対に壊さない。
- **`process.env.TOOL_INPUT` は使わない。** 必ず stdin を読む。

### 3.5 スコープ外（v0.1.0 では作らない）

- 他人のフック（`forge-ace-dispatch-guard.js` 等）の書き換え → `tg doctor` が検出して**報告するだけ**
- `~/.claude/settings.json` の自動編集 → `install.sh --apply` をユーザーが明示実行したときのみ
- PreToolUse でのブロック → 観測に徹する（誤爆コストが高すぎる）
- 独自の cadence ledger 新設 → `skill-stocktake` の `results.json` を再利用し、壊れたパス参照を直すだけ

---

## 4. リポジトリ構成

```
token-guard/
├── SKILL.md              # スキル本体（≤400 行。自分のルールを自分で守る）
├── README.md             # 日本語
├── LICENSE               # MIT
├── install.sh            # 既定 dry-run。--apply で settings.json をバックアップ後にマージ
├── uninstall.sh
├── hooks/                # tg-record.sh / tg-stop-audit.mjs / tg-prompt-gate.mjs / tg-session-start.mjs
├── lib/                  # transcript / claims / verdict / fixedcost / skillbudget / config
├── bin/tg                # doctor | audit | fixed-cost | skill-budget | cadence | ledger
├── config/               # settings.hooks.json / claims.json / thresholds.json / skill-budget.json
├── references/           # weight-classes.md / model-routing.md / failure-modes.md
├── evals/                # 合成 fixture に対する precision/recall
├── tests/                # node --test（依存ゼロ）
└── docs/                 # PLAN.md / FINDINGS.md
```

## 5. 受け入れ条件

1. `node --test tests/` が全パス（fail-open、偽陽性、ブロック上限を含む）
2. `bin/tg doctor` が「不発フック 3 本」を自動検出して報告する
3. `bin/tg fixed-cost` が §2 の実測値を再現する
4. `SKILL.md` が 400 行以下（`bin/tg skill-budget` で自己検査）
5. `install.sh` は引数なしで**何も書き換えない**（dry-run）
6. README あり、MIT LICENSE あり、GitHub に push 済み
7. 個人情報・クライアント名を含まない（public repo）
