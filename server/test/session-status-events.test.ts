import { createSessionStatusSnapshot } from '../src/nodes/sessions/session-status-events';

let failed = 0;
let total = 0;

function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const snapshot = createSessionStatusSnapshot([
  { id: 'alpha', status: 'running' },
  { id: 'beta', status: 'waiting' },
  { id: 'design', status: 'idle', kind: 'document' },
]);

check('connection payload is an explicit status snapshot', snapshot.type === 'sessions:status-snapshot');
check(
  'snapshot preserves current status baselines',
  snapshot.sessions.map(({ id, status }) => `${id}:${status}`).join(',') ===
    'alpha:running,beta:waiting'
);
check(
  'snapshot excludes heartbeat and metadata fields',
  Object.keys(snapshot.sessions[0]).sort().join(',') === 'id,status'
);
check(
  'an empty repository still produces an authoritative snapshot',
  createSessionStatusSnapshot([]).sessions.length === 0
);

console.log(`\n${total - failed}/${total} session status event checks passed`);
process.exit(failed === 0 ? 0 : 1);
