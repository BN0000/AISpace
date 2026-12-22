import { instructionSourceStatus, linkedContextNotice } from '../src/lib/graph/contextPresentation';
import type { InstructionSource } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const complete: InstructionSource = {
  id: 'complete',
  kind: 'generated-copilot',
  label: 'Copilot instructions',
  origin: 'Generated session workspace',
  repository_id: null,
  path: '/workspace/.github/copilot-instructions.md',
  exists: true,
  can_open: true,
  displayed_characters: 120,
  total_characters: 120,
  truncated: false,
  truncation_reason: null,
};

check('complete local source is labeled complete',
  instructionSourceStatus(complete).label === 'Complete');
check('complete source explains that AI Space did not truncate it',
  instructionSourceStatus(complete).detail === 'AI Space did not truncate this 120-character source.');
check('complete source without a character count uses AI Space branding',
  instructionSourceStatus({ ...complete, total_characters: null }).detail ===
    'AI Space did not truncate this local source.');

const truncated = {
  ...complete,
  id: 'truncated',
  displayed_characters: 4000,
  total_characters: 4500,
  truncated: true,
  truncation_reason: 'Preview is limited to 4,000 of 4,500 characters.',
};
check('truncated source receives a clear warning',
  instructionSourceStatus(truncated).label === 'Preview truncated');
check('server truncation reason is preserved',
  instructionSourceStatus(truncated).detail.includes('4,000 of 4,500'));

const remote = { ...complete, id: 'remote', path: null, can_open: false };
check('non-local source is identified as an imported preview',
  instructionSourceStatus(remote).label === 'Imported preview');

check('linked history uses the server explanation',
  linkedContextNotice({
    source_name: 'Source',
    type: 'full_history',
    via: 'link',
    truncated: true,
    truncation_reason: 'First 100 of 140 turns are included.',
  }) === 'First 100 of 140 turns are included.');
check('complete linked history has no warning',
  linkedContextNotice({
    source_name: 'Source',
    type: 'full_history',
    via: 'link',
    truncated: false,
  }) === null);

console.log(`\n${total - failed}/${total} context presentation checks passed`);
if (failed) process.exit(1);
