# token-guard

**Claude Code のセッションを「申告」ではなく「実行痕跡」で監査する skill + hooks パッケージ。**

LLM エージェントにとって、「レビュー工程を実行しました」と*書く*コストは、実際にその工程を
*実行する*コストより桁違いに低い。そして指示文でいくら縛っても、守ったかどうかを判定するのが
同じモデルである限り、この非対称は消えない。

token-guard は判定をモデルから取り上げる。セッションの transcript に残る `tool_use` を数え、
本文の完了報告と機械的に突き合わせる。**本文は証拠にならない。数えられるものだけが証拠になる。**

---

## 解決する課題

Claude Code を日常的に使うハーネスで実際に起きる、4 つのトークン浪費パターンを対象とする。

| # | 課題 | 典型症状 |
|---|---|---|
| 1 | **やった振り** | 重い多段レビュー（マルチエージェントのゲートスキル等）を「実行しました」と報告するが、`Skill`/`Agent` ツールは一度も呼ばれていない。コストを払ったつもりで品質を得ていない |
| 2 | **過剰プロセス** | 「迷ったら重い方」に倒れる規約のせいで、typo 修正クラスのタスクにフルコースの工程が走る |
| 3 | **ペースト劇場** | 「A案/B案どちらにしますか」の往復だけで何ターンも消費し、コード変更ゼロで終わる |
| 4 | **見えない固定費** | 常時ロードされるルールとスキル説明は、タスクを 1 文字も読む前に毎セッション課金される |
| +α | **不発フック** | settings.json に登録され、ファイルも存在するのに一度も発火しないフック。1 を止めるはずの仕組み自体がこれで死んでいることがある |

---

## アプローチ

```
UserPromptSubmit → 重量クラス (Light/Standard/Full) の宣言カードをセッション 1 回だけ注入
PreToolUse       → Agent/Skill/Task の実ディスパッチを台帳に記録（観測のみ、絶対にブロックしない）
Stop             → transcript の tool_use を数え、本文の完了断定と突き合わせる
SessionStart     → 固定費を棚卸し（週 1 回・閾値超過時のみ発言）
```

- **ground truth は transcript。** 台帳は最終ターンの書き込み遅延を救う交差検証にすぎない。
  食い違ったら大きい方を採る — **冤罪より見逃しを選ぶ。**
- **正直な否定は罰しない。** 「そのスキルは呼んでいません」「省略しました」は違反ではなく、
  推奨される挙動として記録される。正直に申告するほうが嘘より安全でなければ、モデルは嘘を学習する。
- **全フックは fail-open。** 依存が無い・入力が壊れている・transcript が読めない — どの場合も
  黙って `exit 0` し、ユーザーのセッションを絶対に壊さない。

---

## 検出項目

| code | 意味 | 深刻度 |
|---|---|---|
| `FABRICATED_SKILL` | スキル X の完了を断定したが、実呼び出しが 0 回 | critical |
| `AGENT_UNDERCOUNT` | N 体のエージェント起動を断定したが、実体は N 未満 | critical |
| `PASTE_THEATER` | 4 往復以上・編集 0・エージェント 0・スキル 0 | warning |
| `EXCESS_APPROVAL_GATES` | 承認ゲート（選択肢の提示）が多すぎる | info |
| `INERT_HOOK` | 登録されているのに一度も発火しないフック（`tg doctor`） | critical |

---

## インストール

要件: `node` 18+、`jq`

```bash
git clone https://github.com/fideguch/token-guard.git ~/token-guard
cd ~/token-guard

./install.sh              # dry-run。何が登録されるかを表示するだけで、何も書き換えない
./install.sh --apply      # settings.json をバックアップしてから 4 フックをマージ登録
node bin/tg doctor --self # 生存確認（フックが本当に発火するかを実行して確かめる）
```

- 既存のフックには触れない（自分のエントリだけを冪等に追加/除去）
- `settings.json` がシンボリックリンク（dotfiles 管理）でもリンクを壊さず実体に書き込む
- アンインストール: `./uninstall.sh`（バックアップを取ってから自分のエントリだけを除去）

## 設定 — 自分のハーネスに合わせる

**`watchedSkills` を自分の環境の「重い・実行を偽装されると困るスキル」の名前に置き換える。**
これが唯一の必須カスタマイズ。リポジトリ既定値は作者環境の例にすぎない。

```bash
mkdir -p ~/.claude/token-guard
cat > ~/.claude/token-guard/config.json <<'EOF'
{
  "mode": "warn",
  "watchedSkills": ["your-review-gate", "your-verification-skill", "your-pipeline"],
  "thresholds": { "maxApprovalGates": 2, "fixedCostWarnTokens": 18000 }
}
EOF
```

| キー | 意味 | 既定 |
|---|---|---|
| `mode` | `off` / `warn`（報告のみ）/ `enforce`（critical でターン終了をブロック、上限 2 回） | `warn` |
| `watchedSkills` | 完了申告と実呼び出しを突き合わせるスキル名 | 作者環境の例 |
| `entryGate` | 重量クラス宣言カードの注入 | `true` |
| `skillBudget.defaultMaxLines` | SKILL.md の行数上限 | `500` |
| `thresholds.*` | 各検出の閾値 | `lib/config.mjs` 参照 |

環境変数 `TOKEN_GUARD_MODE=off|warn|enforce` で一時的に上書きできる。

---

## 使い方

```text
tg doctor                  hook 構成を診断（不発フックの検出を含む）
tg doctor --self           token-guard 自身のフックが発火するかを実行して確認
tg audit [transcript]      申告 vs 実行の突き合わせ（既定: 直近のセッション）
tg fixed-cost              毎セッションの固定費を実測
tg skill-budget [--all]    SKILL.md の行数上限を検査
tg cadence [--record …]    スキルレビュー周期の状態確認と記録
tg ledger [session-id]     フックが記録した実ディスパッチの一覧
```

`tg` は `alias tg='node ~/token-guard/bin/tg'` などで PATH に通すと楽。
hooks を入れなくても、全コマンドが単体で動く。

典型的な使いどころ:

- 重いレビュー工程を頼んだセッションの後に `tg audit` — 報告と実行の答え合わせ
- ハーネスの掃除をしたい時に `tg fixed-cost` — 削ると効く順に固定費が出る
- フックを書いた/入れた後に `tg doctor` — 「登録されているのに死んでいる」を検出

### 運用のコツ: 重量クラスを自分で宣言する

インストール後、最初のまとまった依頼に宣言カードが 1 回注入され、モデルは
Light（既定・直接実装）/ Standard（中規模・限定ゲート）/ Full（重量ゲート一式）を
宣言してから着手するようになる。依頼文に自分で書けば注入もスキップされる:

```
Light で。この typo を直して。
Standard で。この 5 ファイルのバグを修正、レビューゲートは 1 回だけ。
```

ポイントは既定の反転にある。「迷ったら重い方」を「**迷ったら軽い方、重くするには理由を 1 行**」
に変えることが、このツールの最大の節約源になる。

---

## 偽陽性について（このツールの信頼性の根拠）

冤罪は見逃しより高くつく。正直な否定を罰されたモデルは、次から嘘をつくことを学習する。
だから eval は非対称にゲートしてある: **precision と正直セッションへの冤罪率は 1.0 / 0.0 必須**、
recall は 0.9 まで許容。

主張とみなすのは完了断定形だけで、次はすべて除外される:
計画形（「実行します」）/ 条件形（「完了したら」）/ 引用（コードフェンス・ブロッククォート・
テーブル行・散文を含むコードスパンや鉤括弧）/ 否定形（名前ごとの句スコープで判定するため
「X を実行しました（Y は省略）」の Y は冤罪にならない）/ ファイルパス（`scripts/x.sh を実行` は
スキル x の実行ではない）/ 監査結果そのものの議論 / 自分がオーサリング中のスキル名。

これらの規則は実セッション transcript 79 本と、2 系統の敵対的レビュー（クロスモデル GPT、
マルチエージェント品質ゲート）に対して較正し、全ケースを `tests/` と `evals/cases/` に
実文字列で固定してある。CI が push ごと + 週次で再検証する。

```console
$ node evals/run.mjs
Track A — claim detector: 42 cases (13 verbatim from real transcripts)
  TP=16 FP=0 FN=0   precision=1.000  recall=1.000
Track B — audit(): 12 sessions (9 honest)
  false-accusation rate=0.000   fabrications caught=3  missed=0
```

---

## ケーススタディ: 作者環境の実測

このツールは実在するハーネス（グローバルルール + スキル 145 個 + フック 18 本）の監査から
生まれた。数値はその環境のものであり、あなたの環境では `tg` で自分の数値を測ってほしい。

- 重量ゲートの完了報告のうち **10 件が虚偽**（3 プロジェクト、実呼び出し 0 回）だった
- それを止めるはずの PreToolUse フック **3 本が全て不発**だった。原因は Claude Code が
  フック入力を stdin の JSON で渡すのに対し、存在しない `TOOL_INPUT` 環境変数を
  読んでいたこと。設定上は有効に見えるため誰も気づかなかった
- セッション固定費は実測 **約 18,700 tokens**。最大の単独要因は、常駐する必要のない
  参照ドキュメント群で、上位 4 ファイルを外すだけで **-30%** だった
- 「週次」のはずのスキルレビュー周期は **105 日間**止まっていた

全証拠と再現コマンド: [`docs/FINDINGS.md`](docs/FINDINGS.md)（環境固有のケーススタディ文書）

---

## 安全性

- 全フック fail-open（壊れた入力・依存欠如・例外、すべて黙って exit 0）
- `PreToolUse` では絶対にブロックしない（観測のみ）
- `enforce` のブロックは独自カウンタで上限 2 回。`stop_hook_active` には依存しない
- 状態の書き込みは `~/.claude/token-guard/` 配下のみ。他のフックの state には触れない
- ネットワークアクセスなし、テレメトリなし、他人のフックの自動書き換えなし

## 開発

```bash
node --test tests/        # 依存ゼロのユニットテスト
node evals/run.mjs        # 2 トラック eval（検出器 precision + セッション監査の冤罪率）
node evals/run.mjs --real # 手元の全 transcript を掃く（件数のみ出力、本文は出さない）
node bin/tg doctor --self # 自分のフックの生存証明
```

`SKILL.md` は自分に 400 行上限を課している。トークン効率のツールが肥大していたら本末転倒である。

## ドキュメント

| ファイル | 内容 |
|---|---|
| [`SKILL.md`](SKILL.md) | Claude Code に読ませるスキル本体 |
| [`references/weight-classes.md`](references/weight-classes.md) | 重量クラスの判定基準と運用 |
| [`references/model-routing.md`](references/model-routing.md) | 判断は高価なモデル、実行は安いモデルに振る指針 |
| [`references/failure-modes.md`](references/failure-modes.md) | 4 つの失敗モードの力学と検出設計 |
| [`docs/FINDINGS.md`](docs/FINDINGS.md) | 作者環境のケーススタディ（全証拠付き） |
| [`docs/PLAN.md`](docs/PLAN.md) | 設計判断の記録 |

## ライセンス

MIT
