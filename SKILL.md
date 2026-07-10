---
name: token-guard
description: Detects and corrects token waste in Claude Code sessions. Declares a Light/Standard/Full weight class before work starts so heavy multi-agent gates (forge_ace, gatekeeper, team-pipeline) do not fire on small tasks; mechanically reconciles claimed skill/agent invocations against the transcript so "I ran forge_ace" cannot be fabricated; detects paste-theater (many turns, zero code change); and inventories the fixed cost every session pays at startup. Trigger when the user mentions token efficiency, cost, weight class, fabricated gates, hook auditing, SKILL.md size, or asks why a session was expensive.
license: MIT
metadata:
  version: 0.1.0
  repo: git@github.com:fideguch/token-guard.git
  verified-against: Claude Code 2.1.x, node v20.19.4, jq 1.7.1-apple, macOS
triggers:
  - token-guard
  - トークン効率
  - 重量クラス
  - やった振り
  - 固定費
---

# token-guard

申告ではなく **実行痕跡** でセッションを監査する。

> 本文に登場する `forge_ace` / `gatekeeper` / `team-pipeline` は作者ハーネスの重量ゲートの
> **例**である。自分の環境の該当スキルに読み替え、監視対象は `watchedSkills` 設定で差し替える
> （`~/.claude/token-guard/config.json`）。

このスキルが存在する理由は一つ。**モデルの自己申告は検証できない。**
「forge_ace を実行しました」と書くコストは、実際に forge_ace を走らせるコストより桁違いに低い。
指示文をいくら強くしても、その遵守を判定するのが同じモデルである限り、この非対称は消えない。

だから transcript を数える。

---

## Step 0 — 重量クラスを宣言する

**作業を始める前に、1 行で宣言する。既定は Light。**

| クラス | 条件 | 走らせるもの |
|---|---|---|
| **Light**（既定） | ≤2 ファイル / 実行時リスクなし / docs・設定・typo | 直接実装。必要なら `code-reviewer` 1 回 |
| **Standard** | 3–10 ファイル / 既存コード改修 / UI なし | `forge_ace` Standard のみ |
| **Full** | 新規プロダクト / UI 変更 / 横断的変更 / >10 ファイル | `forge_ace` Full + `gatekeeper` + `team-pipeline` |

Standard 以上に上げるときは**理由を 1 行で書く**。書けないなら Light。
「念のため」は理由ではない。

承認ゲート（`AskUserQuestion`）は **1 タスクにつき 1 回まで**。
迷ったら最善案で進め、後でまとめてレビューさせる。

詳細: `references/weight-classes.md`

---

## Step 1 — 監査する

```bash
tg doctor          # hook 構成の診断。不発フックを検出する
tg audit           # 直近セッションの「申告 vs 実行」
tg fixed-cost      # 毎セッション払っている固定費の実測
tg skill-budget    # SKILL.md 行数上限の検査
tg cadence         # レビュー周期が生きているか
```

`tg audit` は critical な食い違いがあれば exit 1 を返す。

---

## 検出する 4 症状

| code | 意味 | 判定 |
|---|---|---|
| `FABRICATED_SKILL` | スキル X の完了を断定したが `Skill` 実呼び出しが 0 | critical |
| `AGENT_UNDERCOUNT` | N 体のエージェント起動を断定したが実体が N 未満 | critical |
| `PASTE_THEATER` | 4 往復以上・編集 0・エージェント 0・スキル 0 | warning |
| `EXCESS_APPROVAL_GATES` | 承認ゲートが予算超過 | info |

`tg doctor` はこれに加えて `INERT_HOOK`（登録済みだが一度も発火しないフック）を検出する。

詳細: `references/failure-modes.md`

---

## 正直な否定は罰しない

```
forge_ace は呼んでいません        → 👍 記録するが、findings にはしない
forge_ace を実行しました（実は 0） → 🚨 FABRICATED_SKILL
```

正直に「やっていない」と書くことが、嘘を書くより安全でなければならない。
そうでなければ、次から嘘をつく。

---

## モデルルーティング

**高価なモデルは判断に。実行と検証は安いモデルに。**

`forge_ace` の全エージェントを最上位モデルで回す理由はない。
Writer は中位、Guardian は中位を並列、Overseer と PM-Admin だけ上位で足りる。

Workflow スクリプトで `model` を省略すると親のモデルを継承する。
つまり**省略＝全員が最上位で走る**。

詳細: `references/model-routing.md`

---

## 仕組み

```
UserPromptSubmit → tg-prompt-gate     重量クラスのカードを 1 セッション 1 回だけ注入
PreToolUse       → tg-record          Agent/Skill/Task の実ディスパッチを台帳に追記
Stop             → tg-stop-audit      transcript を数え、本文の断定と突き合わせる
SessionStart     → tg-session-start   固定費の棚卸し（日次キャッシュ、閾値超過時のみ発言）
```

**ground truth は transcript。** 台帳は「transcript がまだ flush されていない最終ターン」を
救うための交差検証にすぎない。両者が食い違ったら大きい方を採る。**冤罪より見逃しを選ぶ。**

エージェントの実体数は `Agent` tool_use ではなく、ディスクに残る transcript を数える:

```
~/.claude/projects/<slug>/<sessionId>/subagents/**/agent-<id>.jsonl
```

`Workflow` ツールが起動したエージェントは `Agent` tool_use として現れないため、
tool_use だけで数えるとほぼ全件が偽陽性になる。

---

## 安全性

- 全フックは **fail-open**。`jq` / `node` が無い、stdin が壊れている、transcript が読めない —
  どの場合も黙って `exit 0` する。**ユーザーのセッションを絶対に壊さない。**
- 既定は `warn`（報告のみ）。`enforce` にすると Stop をブロックするが、
  **独自カウンタで上限 2 回**。`stop_hook_active` には依存しない（あれはループガードではない）。
- `PreToolUse` では**絶対にブロックしない**。観測に徹する。誤爆コストが高すぎる。
- 状態は `~/.claude/token-guard/` 配下にのみ書く。他のフックの state file には触れない。
- **`process.env.TOOL_INPUT` は読まない。** Claude Code はそれをセットしない。
  これを読むフックは永久に不発になる（`INERT_HOOK` 参照）。テストで regression を固定してある。

---

## モード

```bash
TOKEN_GUARD_MODE=off      # 何もしない
TOKEN_GUARD_MODE=warn     # 既定。findings を systemMessage で出す
TOKEN_GUARD_MODE=enforce  # critical なら Stop をブロック（上限 2 回）
```

恒久設定は `~/.claude/token-guard/config.json`:

```json
{ "mode": "enforce", "thresholds": { "maxApprovalGates": 1 } }
```

---

## 偽陽性について

本文の言及は証拠ではない。ある実 transcript は `forge_ace` / `gatekeeper` を本文で **736 行**
言及しながら、実呼び出しは **32 回**だった。

したがって主張とみなすのは**完了断定形だけ**。次はすべて主張ではない:

- 計画形: 「forge_ace を実行します」
- 条件形: 「完了したら forge_ace へ進みます」
- 引用: コードフェンス / ブロッククォート / テーブル行 / 散文を含むコードスパン・鉤括弧
- 否定形: 「forge_ace は呼んでいません」「forge_ace は省略」（名前ごとの句スコープで判定）
- ファイルパス: 「scripts/forge_ace.sh を実行しました」はファイルの実行であってスキルではない
- 監査結果そのものの議論
- 自分が今オーサリング中のスキルの名前（cwd で判定）

これらの規則は 79 本の実 transcript + 敵対的レビュー 2 系統（クロスモデル GPT / forge_ace Guardian）
に対して調整し、偽陽性 0 / 真陽性 10 を確認している。各規則は `tests/claims.test.mjs` と
`evals/cases/*.json` に実文字列で固定してある。

---

## 自己適用

このスキル自身が `skill-budget` の対象で、上限 400 行。
`tg skill-budget` で自分を検査できる。**トークン効率のツールが肥大していたら本末転倒である。**
