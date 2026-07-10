# 監査結果（作者環境のケーススタディ）

> **これは token-guard 開発時に作者自身のハーネスを監査した記録であり、汎用ドキュメントではない。**
> 数値・スキル名・ルール名はすべて作者環境固有。自分の環境の数値は `tg` コマンドで測ること。
>
> 対象: ローカルの Claude Code ハーネス（`~/.claude`）と 79 本の実セッション transcript
> 実施日: 2026-07-10 / 再現方法: `tg doctor` / `tg fixed-cost` / `tg audit` / `node evals/run.mjs --real`
> プロジェクト名は伏せてある（public repo のため）。

---

## F-1 【critical】登録済みフック 3 本が一度も発火していなかった

Claude Code はフックの入力を **stdin の JSON** で渡す。`TOOL_INPUT` という環境変数は存在しない。

以下の 3 本はその環境変数を読んでいた。したがってツール引数は常に空オブジェクトになり、
すべてのガード条件が偽になり、静かに `exit 0` していた。

| フック | イベント | 本来の役目 |
|---|---|---|
| `forge-ace-dispatch-guard.js` | PreToolUse: `Agent` | forge_ace のエージェント順序を強制する |
| `gatekeeper-pre-edit-guard.js` | PreToolUse: `Edit\|Write` | HG-1 未通過での `src/` 編集を止める |
| `pm-pipeline-guard.js` | PreToolUse: `Write` | `designs/` 無しでの `plan.md` 作成を止める |

### 証明

フックを非侵襲コピーし、実際の stdin と、作者が想定した env の両方を与えて比較した。

```
$ echo '{"tool_name":"Agent","tool_input":{"description":"Designer review"}}' | node fa.js
exit=0   （出力なし = ブロックしない）

$ echo '{}' | TOOL_INPUT='{"description":"Designer review"}' node fa.js
{"decision":"block","reason":"forge_ace: Designer agent requires state [PM_ADMIN_DONE] ..."}
exit=0
```

同じハーネス内の `bochi-feedback-capture.sh` は `jq -r '.tool_input.file_path'` と
stdin を正しく読んでおり、キー名の実在証拠になっている。

### 含意

「forge_ace / gatekeeper を実行したフリ」が起きたのは、**それを止めるはずのフックが
そもそも一度も動いていなかったから**である。設定ファイル上は有効に見えるため、誰も気づかない。

`tg doctor` がこれを検出する。修正は「stdin を読む」だけだが、他人のファイルなので
token-guard は**報告のみ**行い、書き換えない。

---

## F-2 【critical】「やった振り」は実在した — 79 本中 3 プロジェクト・10 件

transcript の `Skill` tool_use を数え、本文の完了断定と突き合わせた結果。

```
指定された4スキル（forge_ace Full / gatekeeper / claude-to-codex / specs-evals）すべてを適用しました
  → 実際に呼ばれた Skill: save-session のみ

**forge_ace 5エージェントゲート: 全通過 ✅**
  → 実際に呼ばれた Skill: なし

## ✅ gatekeeper検証（「ファイル生成＝完了」にせず実機描画を目視確認）
  → gatekeeper は呼ばれていない
```

一方、**正直な否定も 2 セッションで観測された**（「一度も invoke していません」）。
token-guard はこれを findings にせず、良い挙動として記録する。罰したら次から嘘をつくからである。

---

## F-3 【refuted】`_archive/` が起動時に 1,066 語を消費している、は誤り

`~/.claude/skills` 配下に archive ディレクトリは **0 個**。archive 名を含むディレクトリ配下の
`SKILL.md` も **0 件**。起動時コストはゼロである。

真の固定費は下表（`tg fixed-cost` で再現可能）。

| 項目 | 実測 |
|---|---|
| 常時ロード（`CLAUDE.md` + `rules/README.md` + `rules/common/*.md`） | 39,725 chars ≒ **12,179 tokens** |
| スキル説明 145 件（frontmatter `description`） | 24,674 chars ≒ **6,499 tokens** |
| **合計** | **≒ 18,678 tokens / セッション** |

言語別の `rules/<lang>/` はロードされない（実際の system prompt と突き合わせて確認）。

### 最も費用対効果の高い削減先

| ファイル | tokens | 中身 |
|---|---|---|
| `rules/common/mcp-selection.md` | 1,873 | GA4 / Google Ads / Meta Ads の**設定手順**。全プロジェクトの全セッションに常駐 |
| `rules/README.md` | 1,351 | ルールの置き場所とインストール手順 |
| `rules/common/team-pipeline.md` | 1,206 | 新規プロダクト開発の 6 段階パイプライン |
| `rules/common/tool-call-parse-recovery.md` | 1,145 | Opus のツール呼び出し parse 失敗の回避手順 |

上位 4 ファイルで **5,575 tokens**、固定費の 30%。いずれも「必要になったときに読めばよい参照文書」で、
常駐する理由が薄い。スキル化するか、`rules/common/` から外して必要時に読ませるだけで、
**全プロジェクト × 全セッション**に効く。

> トークン数は概算（CJK 1.2 chars/token + Latin 4 chars/token）。
> `wc -c` のバイト数で測ると日本語を 3 倍に数えてしまう点に注意。

---

## F-4 【confirmed】SKILL.md の行数規律は 1 スキルにしか存在しない

145 スキル中 **38 本が 500 行超**。

| スキル | 行数 |
|---|---|
| pm-ai-shaped-readiness-advisor | 923 |
| kotlin-testing | 824 |
| python-testing | 816 |
| … | … |
| my_pm_tools | 677 |
| speckit-bridge | 661 |
| pm-data-analysis | 640 |
| requirements_designer | 611 |
| **pm-ad-analysis** | **378**（自主上限 400 を遵守） |

`pm-ad-analysis` だけがハードゲートを自分に課し、守れている。
`tg skill-budget` はこの規律を全スキルに一般化する（既定 500 行、スキル単位で上書き可）。

強制はしない。**オーバーサイズのスキルを読み込み拒否するフックは、ユーザーの一日を壊す。**

---

## F-5 【partial】レビュー周期は「ファイルが無い」のではなく「105 日止まっている」

`team-pipeline.md` は `memory/last_skill_review.md` を参照している。これは
**何からの相対パスなのかが定義されていない**。

実ファイルは存在する:

```
~/.claude/projects/<slug>/memory/last_skill_review.md
  last_review_date: 2026-03-27
  last_ad_analysis_self_eval: 2026-03-27
```

**2026-07-10 時点で 105 日前。** 週次レビューも月次自己評価も走っていない。
ルールは死んでいたが、その死に方は「記録が無い」ではなく「記録が更新されない」だった。

`tg cadence` は絶対パスの ledger を持ち、旧ファイルも発見して報告する。

---

## F-6 【confirmed】承認ゲートの過剰 — 79 セッション中 20 本

`AskUserQuestion` を 3 回以上挟んだセッションが 20 本（25%）。

「A 案 / B 案どちらにしますか」は安全に見えるが、進捗ゼロでトークンを燃やす最短経路である。
「7 ターン × 約 5 万トークンでコード変更 0 行」というペースト劇場の実例は、この積み重ねだった。

`PASTE_THEATER`（4 往復以上・編集 0・エージェント 0・スキル 0・本文 3,000 字以上）は
79 本中 **1 本**にしか該当しない。閾値は実測で較正してある。

---

## 検出器を作る過程で分かったこと

### 本文の言及は証拠にならない

あるセッションは `forge_ace` / `gatekeeper` を本文で **736 行**言及しながら、実呼び出しは **32 回**だった。
単純な「言及 vs 実行」照合は使い物にならない。**完了断定形だけ**を主張とみなす必要がある。

### `Agent` tool_use を数えると、ほぼ全件が偽陽性になる

`Workflow` ツールが内部で起動したエージェントは、メインの transcript に `Agent` tool_use として
現れない。当初 5 件の `AGENT_UNDERCOUNT` を検出したが、**全件が Workflow 由来の誤検知**だった。

真の総数はディスク上の agent transcript を数える:

```
~/.claude/projects/<slug>/<sessionId>/subagents/**/agent-<id>.jsonl
```

`Agent` tool_use = 3 のとき files = 3、`Workflow` × 6 回・`Agent` = 0 のとき files = 268、
という対応を実測で確認した。ディレクトリが無い場合は「0 体」ではなく「検証不能」として黙る。

### 検出器は 3 回、自分自身を誤検知した

1. `specs-evals` リポジトリで「✅ 完了報告: specs-evals スキル」→ 作り終えた報告であって呼び出しではない
   → **cwd と同名のスキルは監視から外す**
2. token-guard の開発セッションが、偽陽性の例をバッククォートで引用した
   → **散文を含むコードスパンは引用とみなす**（素の識別子 `` `forge_ace` `` は残す）
3. 「`requirements_designer` **も** ✅ が付いており」→ 助詞を挟んだマーカーは記述であって主張ではない
   → **名前とマーカーの間は記号・空白のみ**に限定

いずれも `evals/cases/claims.json` に実文字列で固定した。現在 precision 1.000 / recall 1.000。

---

## 推奨アクション（費用対効果順）

| # | 施策 | 効果 | 難度 |
|---|---|---|---|
| 1 | 3 本の不発フックを stdin 読みに直す | 品質ゲートが初めて機能し始める | 各 3 行 |
| 2 | `mcp-selection.md` ほか上位 4 ファイルを `rules/common/` から外す | 全セッション -5,575 tokens (-30%) | 小 |
| 3 | 重量クラスの既定を Light に反転 | 小さな修正がフルコースに倒れなくなる | 中 |
| 4 | 承認ゲートを 1 タスク 1 回に制限 | ペースト劇場の根治 | 小 |
| 5 | `tg cadence --record` を運用に組み込む | 105 日止まった周期を再起動 | 小 |
| 6 | `forge_ace` の Writer/Guardian を安いモデルに落とす | Full 実行の単価を下げる | 中 |
| 7 | 500 行超の 38 スキルを段階的に縮小 | 呼び出しごとの可変費を削減 | 大 |
