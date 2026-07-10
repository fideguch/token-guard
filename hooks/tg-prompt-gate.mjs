#!/usr/bin/env node
/**
 * token-guard UserPromptSubmit hook — the entry gate.
 *
 * The global rules in this harness make the heavy path the default: existing-code changes route
 * through forge_ace unless they are "1-2 files with no risk", team-pipeline runs six stages with
 * score gates, and "review" triggers an 8-axis rubric. Left to itself the model escalates,
 * because escalating looks safe. This inverts the default and demands a reason to climb.
 *
 * It injects once per session and never blocks. The card is deliberately tiny: a tool that
 * fights context bloat cannot cost 2,000 tokens to say so.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const lib = (name) => pathToFileURL(path.join(HERE, '..', 'lib', name)).href;

/** Conversation, not work. Injecting a routing card here is pure overhead. */
const TRIVIAL = /^\s*(?:はい|いいえ|ok|ｏｋ|yes|no|thanks?|ありがとう|続けて|continue|go|y|n)\s*[。.!！]?\s*$/i;

/** The user already declared a class — say nothing. */
const ALREADY_DECLARED = /\b(?:light|standard|full)\b|軽量|ライト|フルコース|重量クラス|pipeline skip/i;

/** Below this, a prompt is an aside, not a task. Japanese packs a request into few characters. */
const MIN_PROMPT_CHARS = 25;

const CARD = `<token-guard>
このタスクの重量クラスを最初に1行で宣言してから着手すること。既定は Light。

- Light (既定): ≤2ファイル / 実行時リスクなし / docs・設定・typo
  → forge_ace, gatekeeper, team-pipeline は走らせない。planner は grep 相当の調査まで。
- Standard: 3-10ファイル / 既存コード改修 / UIなし
  → forge_ace Standard のみ。team-pipeline は回さない。
- Full: 新規プロダクト / UI変更 / 横断的変更 / >10ファイル
  → forge_ace Full + gatekeeper + team-pipeline。

Standard 以上に上げるときは理由を1行で述べること。理由が書けないなら Light。
承認ゲート (A案/B案どちらにしますか) は1タスクにつき最大1回。迷ったら最善案で進め、後でまとめてレビューさせる。
「実行した」と書けるのは実際にツールを呼んだときだけ。呼んでいないなら呼んでいないと書く。
</token-guard>`;

async function main() {
  const { readHookInput, TG_HOME } = await import(lib('util.mjs'));
  const { loadConfig } = await import(lib('config.mjs'));

  const config = loadConfig();
  if (config.mode === 'off' || !config.entryGate) return;

  const input = readHookInput();
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  if (!prompt || prompt.length < MIN_PROMPT_CHARS || TRIVIAL.test(prompt) || ALREADY_DECLARED.test(prompt)) return;

  const marker = path.join(TG_HOME, 'sessions', `${input.session_id || 'unknown'}.gate`);
  if (fs.existsSync(marker)) return;
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, '1');
  } catch {
    return; // cannot dedupe → stay quiet rather than inject on every prompt
  }

  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: CARD },
      suppressOutput: true,
    })}\n`,
  );
}

main().catch(() => {});
