import type { CopilotTurn } from './copilot-store';

export interface ContextBlock {
  id: string;
  sequence: number;
  title: string;
  goal: string;
  outcome: string;
  decisions: string[];
  start_turn_index: number;
  end_turn_index: number;
  turn_count: number;
  started_at: string;
  ended_at: string;
  turns: CopilotTurn[];
}

const CONTINUATION = /^(again|continue|do it|fix it|go ahead|proceed|yes|no|ok|okay|great|sure|retry|try again|keep going|sounds good|make it so|revert it|push it|use that)\b/i;
const TOPIC_SHIFT = /^(add|build|create|design|explain|explore|implement|investigate|now|remove|review|switch|try|what about|write)\b/i;
const DECISION_SIGNAL = /\b(decid(?:e|ed|ing)|because|root cause|found|confirmed|instead|therefore|interpret(?:ed|ation)?|implemented|built|fixed|verified|reproduced|chose|approach|must|should|the blocker|the issue)\b/i;
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'do', 'for',
  'from', 'how', 'i', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this',
  'to', 'we', 'what', 'when', 'with', 'you',
]);

function clean(text: string | null): string {
  return (text ?? '')
    .replace(
      /<(system(?:_|-)[a-z0-9_-]+|current_datetime|tools_changed_notice)\b[^>]*>[\s\S]*?<\/\1>/gi,
      ''
    )
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncate(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, length - 1).trimEnd()}…`;
}

function topicWords(text: string): Set<string> {
  return new Set(
    clean(text)
      .toLowerCase()
      .match(/[a-z0-9][a-z0-9_-]{2,}/g)
      ?.filter((word) => !STOP_WORDS.has(word)) ?? []
  );
}

function topicOverlap(left: string, right: string): number {
  const a = topicWords(left);
  const b = topicWords(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / Math.min(a.size, b.size);
}

function startsNewBlock(turn: CopilotTurn, current: CopilotTurn[]): boolean {
  const prompt = clean(turn.user_message);
  if (!prompt || CONTINUATION.test(prompt)) return false;
  if (current.length >= 6) return true;

  const goal = clean(current.find((item) => clean(item.user_message))?.user_message ?? null);
  const wordCount = prompt.split(/\s+/).filter(Boolean).length;
  if (topicOverlap(goal, prompt) >= 0.2) return false;
  if (wordCount <= 10 && !TOPIC_SHIFT.test(prompt)) return false;
  if (TOPIC_SHIFT.test(prompt)) return true;
  return current.length >= 3;
}

function extractDecisions(turns: CopilotTurn[]): string[] {
  const candidates = turns.flatMap((turn) => {
    const response = (turn.assistant_response ?? '').replace(/```[\s\S]*?```/g, ' ');
    const headings = [...response.matchAll(/^#{1,4}\s+(.+)$/gm)]
      .map((match) => clean(match[1]))
      .filter((heading) => heading.length >= 8);
    const sentences = response
      .split(/(?:\n{2,}|(?<=[.!?])\s+(?=[A-Z]))/)
      .map(clean)
      .filter((sentence) => DECISION_SIGNAL.test(sentence));
    return [...headings, ...sentences];
  });

  const seen = new Set<string>();
  const decisions: string[] = [];
  for (const candidate of candidates) {
    const value = truncate(candidate, 180);
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    decisions.push(value);
    if (decisions.length === 5) break;
  }
  return decisions;
}

function extractOutcome(turns: CopilotTurn[]): string {
  const responses = turns
    .map((turn) => turn.assistant_response ?? '')
    .filter((response) => clean(response));
  if (responses.length === 0) return '';

  const response = responses[responses.length - 1];
  const paragraphs = response
    .split(/\n{2,}/)
    .map(clean)
    .filter((paragraph) => paragraph.length >= 24);
  return truncate(paragraphs[paragraphs.length - 1] ?? clean(response), 420);
}

function finishBlock(turns: CopilotTurn[], sequence: number): ContextBlock {
  const first = turns[0];
  const last = turns[turns.length - 1];
  const goal = clean(turns.find((turn) => clean(turn.user_message))?.user_message ?? null)
    || 'Assistant-led continuation';

  return {
    id: `turn-${first.turn_index}`,
    sequence,
    title: truncate(goal, 80),
    goal: truncate(goal, 420),
    outcome: extractOutcome(turns),
    decisions: extractDecisions(turns),
    start_turn_index: first.turn_index,
    end_turn_index: last.turn_index,
    turn_count: turns.length,
    started_at: first.timestamp,
    ended_at: last.timestamp,
    turns,
  };
}

/**
 * Group conversation turns into user-understandable logic branches.
 *
 * Copilot stores one turn per user direction and assistant response. A new,
 * substantive topic shift starts a block; short follow-ups, approvals and
 * retries stay with the branch they continue. Blocks are capped so a long
 * feedback loop remains readable and always has a precise fork cutoff.
 */
export function buildContextBlocks(turns: CopilotTurn[]): ContextBlock[] {
  const ordered = [...turns].sort((a, b) => a.turn_index - b.turn_index);
  const groups: CopilotTurn[][] = [];

  for (const turn of ordered) {
    const current = groups[groups.length - 1];
    if (!current || startsNewBlock(turn, current)) {
      groups.push([turn]);
    } else {
      current.push(turn);
    }
  }

  return groups.map((group, index) => finishBlock(group, index + 1));
}
