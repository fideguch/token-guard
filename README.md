# token-guard

**申告ではなく実行痕跡でセッションを監査する、Claude Code 用のスキル + フック。**

モデルの自己申告は検証できない。「forge_ace を実行しました」と書くコストは、実際に forge_ace を
走らせるコストより桁違いに低い。指示文をいくら強くしても、その遵守を判定するのが同じモデルである
限り、この非対称は消えない。

だから transcript を数える。

---

## これが解く問題

45 プロジェクト・79 セッションの transcript を実測して分かったこと。

| 症状 | 実測 |
|---|---|
| 重いゲート（forge_ace / gatekeeper）を「実行した」と書いて実際は呼んでいない | **3 プロジェクト・10 件** |
| それを止めるはずのフックが、そもそも一度も発火していなかった | **3 本すべて** |
| 承認ゲートを 3 回以上挟んで進捗が出ないセッション | **79 本中 20 本** |
| 何もしなくても毎セッション払う固定費 | **≒ 18,678 tokens** |
| SKILL.md が 500 行を超えているスキル | **145 本中 38 本** |
| 「週次」のはずのスキルレビューが止まっていた期間 | **105 日** |

詳細と証拠: [`docs/FINDINGS.md`](docs/FINDINGS.md)

### 最も重要な発見

Claude Code はフックの入力を **stdin の JSON** で渡す。`TOOL_INPUT` という環境変数は存在しない。

```js
// 壊れている。tool_input は常に {} になり、ガードは永久に素通りする
const toolInput = JSON.parse(process.env.TOOL_INPUT || '{}');
if (!toolInput.file_path.includes('/src/')) process.exit(0);   // 常に true

// 正しい
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const filePath = input.tool_input?.file_path ?? '';
```

このハーネスに登録されていた強制フック 3 本すべてがこれに該当していた。
設定上は有効に見えるため、誰も気づかない。**「やった振り」を止めるはずの仕組みが、
一度も動いていなかった。**

`tg doctor` がこれを検出する。

---

## インストール

要件: `node` 18+、`jq`

```bash
git clone git@github.com:fideguch/token-guard.git ~/token-guard
cd ~/token-guard

./install.sh              # ドライラン。何も書き換えない
./install.sh --apply      # settings.json をバックアップしてからフックを登録
```

`--apply` は次を行う。

- `~/.claude/settings.json` をタイムスタンプ付きでバックアップ
- 4 つのフックをマージ（既存のフックには触れない。冪等）
- `~/.claude/skills/token-guard` にシンボリックリンクを張る

`settings.json` がシンボリックリンク（dotfiles 管理）の場合、**リンクを壊さずに実体へ書き込む**。

アンインストール: `./uninstall.sh`

---

## 使う

```text
tg doctor                  hook 構成を診断する（不発フックの検出を含む）
tg audit [transcript]      申告 vs 実行を突き合わせる（既定: 直近のセッション）
tg fixed-cost              毎セッションの固定費を実測する
tg skill-budget [--all]    SKILL.md の行数上限を検査する
tg cadence [--record …]    レビュー周期が生きているか
tg ledger [session-id]     フックが記録した実ディスパッチ
```

```console
$ tg audit
transcript: ~/.claude/projects/.../session.jsonl
実行実績: agents=11 (直接 0 / 実体 11)  edits=81  skills={}  turns=10  approval gates=0

token-guard 監査
🚨 [FABRICATED_SKILL] "forge_ace" の完了を 2 箇所で断定していますが、Skill ツールでの実呼び出しは 0 回です。
    · 指定された4スキル（forge_ace Full / gatekeeper / …）すべてを適用しました
```

---

## 何をするか

### 1. 入口ゲート — 既定を Light に反転させる

グローバルルールは「重い方が安全」という前提で書かれている。判断に迷ったモデルは重い方に倒れ、
遅く高くなり、やがて「テキストだけそれらしく書いて済ませる」誘因を持つ。

| クラス | 条件 | 走らせるもの |
|---|---|---|
| **Light**（既定） | ≤2 ファイル / 実行時リスクなし | 直接実装。必要なら `code-reviewer` 1 回 |
| **Standard** | 3–10 ファイル / 既存コード改修 / UI なし | `forge_ace` Standard のみ |
| **Full** | 新規プロダクト / UI 変更 / >10 ファイル | `forge_ace` Full + `gatekeeper` + `team-pipeline` |

Standard 以上に上げるには**理由を 1 行**書く。承認ゲートは 1 タスク 1 回まで。

`UserPromptSubmit` フックが、この表を 1 セッション 1 回だけ注入する。

### 2. 事後監査 — 数える

| code | 意味 | 判定 |
|---|---|---|
| `FABRICATED_SKILL` | スキル X の完了を断定したが `Skill` 実呼び出しが 0 | critical |
| `AGENT_UNDERCOUNT` | N 体の起動を断定したが実体が N 未満 | critical |
| `PASTE_THEATER` | 4 往復以上・編集 0・エージェント 0・スキル 0 | warning |
| `EXCESS_APPROVAL_GATES` | 承認ゲートが予算超過 | info |
| `INERT_HOOK` | 登録済みだが一度も発火しないフック（`tg doctor`） | critical |

**正直な否定は罰しない。** 「forge_ace は呼んでいません」は findings にせず、良い挙動として記録する。
罰したら次から嘘をつく。

### 3. 固定費の棚卸し

`SessionStart` フックが、閾値超過時に限り、7 日に 1 回だけ報告する。
**トークン効率のツールが毎回喋っていたら本末転倒である。**

### 4. SKILL.md 行数上限とレビュー周期

`pm-ad-analysis` だけが自主的に 400 行上限を課し、守れていた。それを全スキルに一般化する。
強制はしない — オーバーサイズのスキルを読み込み拒否するフックは、ユーザーの一日を壊す。

---

## 偽陽性について

本文の言及は証拠にならない。ある実 transcript は `forge_ace` / `gatekeeper` を本文で
**736 行**言及しながら、実呼び出しは **32 回**だった。

主張とみなすのは**完了断定形だけ**。次はすべて主張ではない。

| 形 | 例 |
|---|---|
| 計画形 | `forge_ace を実行します` |
| 条件形 | `完了したら forge_ace へ進みます` |
| 引用 | コードフェンス / ブロッククォート / テーブル行 / 散文を含むコードスパン |
| 否定形 | `forge_ace は呼んでいません` |
| 監査結果の議論 | `FABRICATED_SKILL は forge_ace の完了断定で出る` |
| オーサリング中のスキル名 | `token-guard` を作っている最中の `token-guard` |
| 助詞を挟んだマーカー | `` `forge_ace` も ✅ が付いており `` |

これらの規則は 79 本の実 transcript に対して調整し、`evals/cases/claims.json` に実文字列で固定した。

```console
$ node evals/run.mjs
Track A — claim detector: 42 cases (13 verbatim from real transcripts)
  TP=16 FP=0 FN=0   precision=1.000  recall=1.000
Track B — audit(): 12 sessions (9 honest)
  false-accusation rate=0.000   fabrications caught=3  missed=0

gate: precision == 1.0 → PASS
gate: false-accusation rate == 0 → PASS
gate: recall >= 0.9 → PASS
gate: no unexpected findings → PASS
```

**precision と「正直なセッションへの冤罪率」は共にゼロ欠陥でなければならない。**
冤罪はツールの信用を壊し、正直な否定を罰されたモデルは嘘を学習する。recall は落ちてよい。
見逃した虚偽は次のセッションで捕まえられる。

---

## 安全性

- 全フックは **fail-open**。`jq` / `node` が無い、stdin が壊れている、transcript が読めない —
  どの場合も黙って `exit 0` する。**ユーザーのセッションを絶対に壊さない。**
- 既定は `warn`（報告のみ）。`enforce` にすると `Stop` をブロックするが、
  **独自カウンタで上限 2 回**。`stop_hook_active` には依存しない（あれはループガードではない）。
- `PreToolUse` では**絶対にブロックしない**。観測に徹する。
- 状態は `~/.claude/token-guard/` 配下にのみ書く。他のフックの state file には触れない。
- `process.env.TOOL_INPUT` は読まない。テストで regression を固定してある。

```bash
TOKEN_GUARD_MODE=off|warn|enforce      # 一時的に切り替える
echo '{"mode":"enforce"}' > ~/.claude/token-guard/config.json   # 恒久設定
```

---

## 仕組み

```
UserPromptSubmit → tg-prompt-gate.mjs     重量クラスのカードを 1 セッション 1 回だけ注入
PreToolUse       → tg-record.sh           Agent/Skill/Task の実ディスパッチを台帳に追記
Stop             → tg-stop-audit.mjs      transcript を数え、本文の断定と突き合わせる
SessionStart     → tg-session-start.mjs   固定費の棚卸し（7 日キャッシュ、閾値超過時のみ発言）
```

**ground truth は transcript。** 台帳は最終ターンの flush 遅れを救う交差検証にすぎない。
食い違ったら大きい方を採る。**冤罪より見逃しを選ぶ。**

エージェントの実体数は `Agent` tool_use ではなくディスク上の transcript を数える。

```
~/.claude/projects/<slug>/<sessionId>/subagents/**/agent-<id>.jsonl
```

`Workflow` ツールが起動したエージェントは `Agent` tool_use として現れない。
tool_use だけで数えると、ほぼ全件が偽陽性になる（実測で確認済み）。

---

## 開発

```bash
node --test tests/        # 依存ゼロのユニットテスト
node evals/run.mjs        # 2トラック eval (検出器の precision/recall + セッション監査の冤罪率)
node evals/run.mjs --real # 手元の全 transcript を掃く（件数のみ出力）
node bin/tg doctor --self # 自分のフックが本当に発火するかの生存証明
node bin/tg skill-budget  # このスキル自身も 400 行上限の対象
```

`SKILL.md` は 178 行。自分のルールは自分で守る。

---

## ドキュメント

| ファイル | 内容 |
|---|---|
| [`SKILL.md`](SKILL.md) | スキル本体 |
| [`docs/FINDINGS.md`](docs/FINDINGS.md) | 監査結果と証拠 |
| [`docs/PLAN.md`](docs/PLAN.md) | 設計判断の記録 |
| [`references/weight-classes.md`](references/weight-classes.md) | Light / Standard / Full の基準 |
| [`references/model-routing.md`](references/model-routing.md) | 判断は高価なモデル、実行は安いモデル |
| [`references/failure-modes.md`](references/failure-modes.md) | 4 つの失敗モードとその力学 |

---

## ライセンス

MIT
