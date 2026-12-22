import { buildContextBlocks } from '../src/cli/context-blocks';
import type { CopilotTurn } from '../src/cli/copilot-store';

const turns: CopilotTurn[] = [
  {
    turn_index: 1,
    user_message: '<current_datetime>now</current_datetime> Design a resilient upload API with retries.',
    assistant_response: '## Design\nI decided to use idempotency keys because retries must not duplicate uploads.',
    timestamp: '2026-01-01T10:00:00Z',
  },
  {
    turn_index: 2,
    user_message: 'do it',
    assistant_response: 'Implemented the endpoint and fixed validation. The API now rejects malformed keys.',
    timestamp: '2026-01-01T10:05:00Z',
  },
  {
    turn_index: 3,
    user_message: 'Explore hypothesis one: the timeout comes from object storage.',
    assistant_response: 'Found that storage is healthy. The root cause is the database lock.',
    timestamp: '2026-01-01T10:10:00Z',
  },
  {
    turn_index: 4,
    user_message: 'again',
    assistant_response: 'Confirmed the lock under load and fixed the transaction scope.',
    timestamp: '2026-01-01T10:15:00Z',
  },
  {
    turn_index: 5,
    user_message: 'Try a queue-based architecture instead.',
    assistant_response: '## Alternative\nBuilt a bounded queue because backpressure is required.',
    timestamp: '2026-01-01T10:20:00Z',
  },
  {
    turn_index: 6,
    user_message: '<system_reminder>Thousands of characters of injected instructions</system_reminder>push it to origin',
    assistant_response: 'Pushed the queue implementation after confirming the remote branch.',
    timestamp: '2026-01-01T10:25:00Z',
  },
];

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const blocks = buildContextBlocks(turns);
check('substantial directions create logical blocks', blocks.length === 3, String(blocks.length));
check('short approval stays in the first branch', blocks[0].turn_count === 2);
check('retry stays in the hypothesis branch', blocks[1].turn_count === 2);
check('new architecture starts another branch', blocks[2].start_turn_index === 5);
check('short real-world continuation stays with the architecture branch',
  blocks[2].turn_count === 2);
check('block has an exact fork cutoff', blocks[1].end_turn_index === 4);
check('system metadata is removed from the goal',
  !blocks[0].goal.includes('current_datetime'), blocks[0].goal);
check('title reflects the user goal',
  blocks[0].title.startsWith('Design a resilient upload API'), blocks[0].title);
check('decision signals are extracted',
  blocks[0].decisions.some((decision) => decision.includes('idempotency keys')),
  blocks[0].decisions.join(' | '));
check('outcome comes from the last turn in the branch',
  blocks[1].outcome.includes('transaction scope'), blocks[1].outcome);
check('blocks retain their underlying messages',
  blocks[0].turns[1].user_message === 'do it');
check('empty history produces no blocks', buildContextBlocks([]).length === 0);
check('turns are sorted before grouping',
  buildContextBlocks([...turns].reverse())[0].start_turn_index === 1);
check('system reminder envelopes never become block titles',
  blocks.every((block) => !block.title.includes('system_reminder')));

console.log(`\n${total - failed}/${total} context block checks passed`);
if (failed) process.exit(1);
