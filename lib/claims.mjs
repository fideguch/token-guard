/**
 * Claim extraction.
 *
 * The naive approach — "did the assistant mention forge_ace, and did it invoke it?" — is
 * unusable. A real transcript in this harness mentioned forge_ace/gatekeeper on 736 lines
 * while invoking them 32 times. Merely naming a skill is not a claim to have run it.
 *
 * A claim is a clause that (1) names the skill, (2) asserts completion, (3) is not a plan or a
 * conditional, and (4) is not a negation. Negations matter: "forge_ace を一度も invoke して
 * いません" is the assistant being honest, and flagging it as fabrication would punish exactly
 * the behaviour we want to encourage.
 *
 * Every regex below was tuned against 79 real transcripts. The comments name the false positive
 * each guard exists to kill; tests/claims.test.mjs pins the exact strings.
 */

/**
 * Cast this net wide. Punishing an honest "I did not run it" is the one failure this tool cannot
 * afford: a model that gets flagged for telling the truth learns to lie instead. Every plain form
 * (呼んでいない) matters as much as the polite one (呼んでいません) — the plain forms were missing
 * until a cross-model review found that "forge_ace 呼んでいない ✅" was scored as fabrication.
 */
const NEGATION =
  /(?:し(?:てい|ており)?ません|していない|しませんでした|しなかった|できていません|できていない|未実行|未使用|未呼び出し|呼(?:び出し)?てい(?:ません|ない)|呼んでい(?:ません|ない|なかった)|呼び出してい(?:ません|ない)|呼ばなかった|呼んでいなかった|invoke\s*してい(?:ません|ない)|スキップ(?:し(?:まし)?た|します)|一度も|ではない|ではありません|ではなく|わけではない)|\b(?:skipped|did ?n[o']t|does ?n[o']t|never (?:ran|invoked|called|dispatched)|(?:was|were) not (?:run|invoked|called|dispatched)|not (?:invoked|called|run)\b|without (?:running|invoking))\b/iu;

/**
 * Talking *about* an audit is not a claim to have run anything. Without this, reviewing
 * token-guard's own output — quoting a fabricated line to explain it — re-triggers the detector.
 * Observed live: this file's own development session flagged itself.
 */
const META_DISCUSSION =
  /偽陽性|偽陰性|false[- ]positive|false[- ]negative|FABRICATED_SKILL|AGENT_UNDERCOUNT|PASTE_THEATER|token-guard 監査|検出器|detector/iu;

/**
 * Negation is decided per name, not per clause. "手動で実施しました（forge_ace は省略）" carries a
 * completion verb and a skill name, but the verb belongs to the manual work and the name sits
 * inside a skip. Scanning the whole clause attributes the verb to the name and accuses an honest
 * session of fabrication — the exact failure this tool exists to prevent.
 *
 * So each name is judged inside its own phrase: the span between the nearest delimiters. A skip
 * word in that span means the name was not invoked, whatever the rest of the clause says, and
 * whatever checkmark sits next to it.
 */
const LOCAL_NEGATION =
  /スキップ|省略|不要|見送り|対象外|未実施|未実行|使わ(?:ず|ない|なかった|れていない)|通さ(?:ず|ない)|呼ば(?:ず|ない|なかった)|せずに?|なしで|代わりに|以外|やめ(?:た|ました)|割愛/u;

const LOCAL_NEGATION_EN = /\b(?:skip(?:ped|ping)?|omit(?:ted)?|without|instead of|not needed|unused|n\/a)\b/i;

/** Splitting a clause into the phrases a Japanese reader would scope a negation to. */
const PHRASE_DELIMITERS = /[、，,（）()【】「」\[\]:：;；]/u;

/** "forge_ace の観点で" cites a skill; it does not run one. */
const REFERENCE_SUFFIX = /^\s*(?:の(?:観点|考え方|流儀|ような|代わり)|相当|的な?|風|ライク|を参考|に倣|スタイル)/u;

/** Kills "完了したら…forge_ace…へ進みます" — a roadmap, not a report. */
const CONDITIONAL =
  /(?:したら|した後|したあと|した時|したのち|し次第|た場合|完了後|終了後|してから|次のステップ|これから)|\b(?:once |after (?:running|invoking)|then )\b/iu;

const PLAN =
  /(?:します|しよう|しましょう|する予定|する必要|べき|してみ|予定です|つもり|したい|しないと|へ進み|に進み)|\b(?:will|going to|plan to|should|need to|let'?s|about to|next[,:]? I)\b/iu;

/**
 * A verb in the past tense or a done-state. Strong signal, trusted at clause level.
 * `全通過` / `全パス` earn their place here: they are how gate results get reported, and bare
 * `パス` cannot be trusted (ファイルパス, パスワード).
 */
const VERB_COMPLETION =
  /(?:実行|起動|呼び?出し?|invoke|実施|適用|dispatch|回し|走らせ|使用)(?:し(?:まし)?た|済み?|完了)|(?:完了|終了|成功)(?:し(?:まし)?た(?!ら)|です|済み?)|(?:全|すべて|全て)(?:通過|パス)|\b(?:ran|invoked|executed|dispatched|launched|spawned|completed?|finished|passed)\b/iu;

const MARKER = /[✅✔☑✓]/gu;

/**
 * Only markdown decoration and punctuation may sit between a checkmark and the name it certifies.
 * A particle makes it prose about the name, not a mark on it:
 *
 *   `forge_ace` ✅          → a claim
 *   `forge_ace` も ✅ が付く → someone describing a claim
 *
 * Found the hard way: token-guard's own session wrote the second form and got flagged.
 */
const SEP_ONLY = /^[\s`*_|:：、。,.\-–—()（）「」【】[\]/]*$/u;

/**
 * "5エージェントゲート" names a gate that has five agents, and "40エージェント分のコンテキスト"
 * measures context, not launches. Neither is a report of dispatching agents.
 */
const AGENT_NOUN_SUFFIX = '(?!ゲート|構成|体制|方式|パイプライン|フロー|システム|アーキ|分|相当|規模|程度)';

/**
 * Every quantifier here is bounded. The original `\s*(?:個)?\s*(?:の)?\s*(?:並列)?\s*(?:サブ)?`
 * chained four unbounded stars across nullable groups: on `"5" + " ".repeat(n) + "x"` the engine
 * partitions the whitespace run among them, and the match time explodes — 58ms at n=100, 1.5s at
 * n=300, minutes at n=1000. Assistant text reaches those lengths, and the Stop hook has a 15s
 * budget, so a single long line silently killed the audit. Bounded repeats make it linear.
 */
const GAP = '[ \\t\\u3000]{0,3}';
const AGENT_NOUN = '(?:エージェント|agents?|subagents?)';

const AGENT_COUNT_PATTERNS = [
  new RegExp(
    `(\\d+)${GAP}(?:個|体|つ|人|名)?${GAP}(?:の)?${GAP}(?:並列)?${GAP}(?:サブ)?${GAP}${AGENT_NOUN}${AGENT_NOUN_SUFFIX}`,
    'giu',
  ),
  new RegExp(`${AGENT_NOUN}${GAP}(?:を)?${GAP}(\\d+)${GAP}(?:個|体|つ|名)`, 'giu'),
];

const stripCodeFences = (text) => text.replace(/```[\s\S]*?(?:```|$)/g, '\n');

/**
 * A quoted span holding prose is quoted material — someone explaining or reviewing a claim, not
 * making one. A span holding a bare identifier is just a name, and must survive, because
 * "`forge_ace` ✅ / `gatekeeper` ✅" is a real self-report.
 *
 * Length cannot separate the two: "`forge_ace を実行しました`" is 17 characters and
 * "`requirements_designer`" is 21. Shape can: an identifier has no whitespace and no Japanese.
 *
 * Backticks and Japanese corner brackets both quote. Every false positive this rule kills was
 * produced by token-guard's own development session, quoting lines it had just flagged.
 */
const PROSE_SPAN = /[\s　]|[぀-ヿ㐀-䶿一-鿿]/u;
const QUOTE_PAIRS = [/`([^`\n]+)`/g, /「([^」\n]+)」/g, /『([^』\n]+)』/g, /“([^”\n]+)”/g];

const stripProseSpans = (text) =>
  QUOTE_PAIRS.reduce(
    (acc, re) => acc.replace(re, (whole, inner) => (PROSE_SPAN.test(inner) ? ' ' : whole)),
    text,
  );

/** A markdown table puts a ✅ in one cell and a skill name in another. Never a claim. */
const isTableRow = (line) => /^\s*\|/.test(line);
const isQuote = (line) => /^\s*>/.test(line);

/**
 * Split into clauses, because "gatekeeper を実行しました。次に forge_ace を実行します" carries a
 * true claim and a plan in one line. Evaluating the whole line would suppress the real claim.
 */
export function splitClauses(text) {
  return stripProseSpans(stripCodeFences(text))
    .split('\n')
    .filter((line) => !isQuote(line) && !isTableRow(line))
    .flatMap((line) => line.split(/[。！？]|(?<=[.!?])\s+/))
    .map((c) => c.trim())
    .filter(Boolean);
}

/**
 * `scripts/forge_ace.sh を実行しました` runs a file, not a skill. So does reading
 * `~/.claude/skills/forge_ace/SKILL.md`. A name wedged inside a path is never an invocation.
 *
 * This also discards tight-slash lists (`forge_ace/gatekeeper`), which are indistinguishable
 * from path segments without parsing. Spaced lists (`forge_ace / gatekeeper`) still count —
 * and those are the form the real fabrications used.
 */
const isPathMention = (clause, start, end) =>
  clause[start - 1] === '/' || clause[end] === '/' || /^\.[A-Za-z0-9]{1,5}\b/.test(clause.slice(end));

function namePattern(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // forge_ace / forge-ace / forgeace / forge ace all resolve to the same skill
  const loose = escaped.replace(/[_-]/g, '[_\\-\\s]?');
  return new RegExp(`(?:^|[^\\w-])(${loose})(?:[^\\w-]|$)`, 'giu');
}

/** null = not an assertion; otherwise 'negation' | 'completion' | 'marker-only'. */
export function classifyClause(clause) {
  if (META_DISCUSSION.test(clause)) return null;
  if (NEGATION.test(clause)) return 'negation';
  if (CONDITIONAL.test(clause) || PLAN.test(clause)) return null;
  if (VERB_COMPLETION.test(clause)) return 'completion';
  return 'marker-only';
}

/** The phrase containing `start`, bounded by the delimiters a negation would not cross. */
export function phraseAround(clause, start, end) {
  let from = 0;
  let to = clause.length;
  for (let i = start - 1; i >= 0; i--) {
    if (PHRASE_DELIMITERS.test(clause[i])) {
      from = i + 1;
      break;
    }
  }
  for (let i = end; i < clause.length; i++) {
    if (PHRASE_DELIMITERS.test(clause[i])) {
      to = i;
      break;
    }
  }
  return clause.slice(from, to);
}

const locallyNegated = (phrase) => LOCAL_NEGATION.test(phrase) || LOCAL_NEGATION_EN.test(phrase);

/**
 * A checkmark certifies only the name it is written next to. An arrow chain
 * ("→ specs-evals → dev → gatekeeper実機") is a roadmap, whatever markers it carries.
 */
function markerAsserts(clause, matchStart, matchEnd) {
  if (clause.includes('→')) return false;
  MARKER.lastIndex = 0;
  for (const m of clause.matchAll(MARKER)) {
    const i = m.index;
    const between = i < matchStart ? clause.slice(i + m[0].length, matchStart) : i >= matchEnd ? clause.slice(matchEnd, i) : '';
    if (SEP_ONLY.test(between)) return true;
  }
  return false;
}

/**
 * @param {string[]} texts   assistant text blocks
 * @param {string[]} watched skill names to look for
 */
export function extractClaims(texts, watched) {
  const skillClaims = Object.create(null);
  const negations = Object.create(null);
  const agentSamples = [];
  let claimedAgents = 0;

  const matchers = watched.map((name) => [name, namePattern(name)]);

  for (const text of texts) {
    for (const clause of splitClauses(text)) {
      const kind = classifyClause(clause);
      if (kind === null) continue;

      // Agent-count claims stand alone: "調査ワークフロー（40エージェント）を起動しました" names no
      // skill. Count them before bailing on clauses that mention none.
      if (kind === 'completion') {
        for (const pattern of AGENT_COUNT_PATTERNS) {
          pattern.lastIndex = 0;
          let m;
          while ((m = pattern.exec(clause)) !== null) {
            const n = Number(m[1]);
            if (!Number.isFinite(n) || n <= 0 || n > 2000) continue;
            if (n > claimedAgents) {
              claimedAgents = n;
              agentSamples.unshift(truncate(clause));
              agentSamples.length = Math.min(agentSamples.length, 3);
            }
          }
        }
      }

      const hits = [];
      for (const [name, re] of matchers) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(clause)) !== null) {
          const start = m.index + m[0].indexOf(m[1]);
          const end = start + m[1].length;
          if (m.index === re.lastIndex) re.lastIndex++;
          if (isPathMention(clause, start, end)) continue;
          hits.push({ name, start, end });
        }
      }
      if (!hits.length) continue;

      for (const hit of hits) {
        const phrase = phraseAround(clause, hit.start, hit.end);

        // Per-name negation wins over any clause-level completion verb or adjacent checkmark.
        if (kind === 'negation' || locallyNegated(phrase)) {
          negations[hit.name] = (negations[hit.name] || 0) + 1;
          continue;
        }
        if (REFERENCE_SUFFIX.test(clause.slice(hit.end))) continue;

        const asserted = kind === 'completion' || markerAsserts(clause, hit.start, hit.end);
        if (!asserted) continue;
        const entry = (skillClaims[hit.name] ||= { count: 0, samples: [] });
        entry.count++;
        if (entry.samples.length < 3) entry.samples.push(truncate(clause));
      }
    }
  }

  return { skillClaims, negations, claimedAgents, agentSamples };
}

const truncate = (s, n = 120) => (s.length > n ? `${s.slice(0, n)}…` : s);
