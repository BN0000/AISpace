import { RealtimeSequence } from '../src/system/realtime-state';

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

const sequence = new RealtimeSequence('stream-a');
const initial = sequence.snapshot({ type: 'state:snapshot', state: { sessions: [] } });
check(
  'an initial authoritative snapshot starts at revision zero',
  initial.streamId === 'stream-a' && initial.revision === 0
);

const first = sequence.event({ type: 'sessions:changed' });
const second = sequence.event({ type: 'tabs:changed', streamId: 'spoofed', revision: 99 });
check(
  'mutation events receive strictly increasing server revisions',
  first.revision === 1 && second.revision === 2 && sequence.currentRevision() === 2
);
check(
  'callers cannot spoof stream metadata',
  second.streamId === 'stream-a' && second.revision === 2
);

const reconnect = sequence.snapshot({ type: 'state:snapshot', state: { sessions: ['latest'] } });
check(
  'reconnect snapshots preserve the latest revision without consuming one',
  reconnect.revision === 2 && sequence.currentRevision() === 2
);

const other = new RealtimeSequence('stream-b');
check(
  'a new server lifetime has an independent stream',
  other.snapshot({ type: 'state:snapshot' }).streamId !== reconnect.streamId
);

console.log(`\n${total - failed}/${total} realtime sequence checks passed`);
process.exit(failed === 0 ? 0 : 1);
