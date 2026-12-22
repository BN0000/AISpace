import assert from 'node:assert/strict';
import { compactNumber, formatCredits, share } from '../src/lib/sessions/sessionUsage';

let checks = 0;
function check(name: string, run: () => void) {
  run();
  checks++;
  console.log(`  PASS  ${name}`);
}

check('token counts are short for big numbers and exact for small ones', () => {
  assert.equal(compactNumber(176_690_000), '176.7M');
  assert.equal(compactNumber(1_202_928), '1.2M');
  assert.equal(compactNumber(4_093), '4,093');
});

check('AI credits and shares round sensibly', () => {
  assert.equal(formatCredits(9165.15), '9,165');
  assert.equal(formatCredits(0.4213), '0.42');
  assert.equal(share(170, 177), '96%');
  assert.equal(share(1, 1000), '<1%');
  assert.equal(share(0, 0), '0%');
});

console.log(`\n${checks}/${checks} session usage format checks passed`);
