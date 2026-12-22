import assert from 'node:assert/strict';
import {
  buildExportRequest, chosenDataBytes, defaultDataIds, filenameFromDisposition, groupExportNodes, parseSpaceFileText, summaryLines,
  type ExportNode,
} from '../src/lib/projects/spaceTransfer';

const nodes: ExportNode[] = [
  { id: 'db', kind: 'database', name: 'Facts', data: { label: 'rows', bytes: 4096, default: false } },
  { id: 's1', kind: 'session', name: 'Lead', data: null },
  { id: 'doc', kind: 'document', name: 'Plan', data: { label: 'Markdown', bytes: 100, default: true } },
  { id: 'big', kind: 'database', name: 'Huge', data: { label: 'rows', bytes: 9e8, default: true, tooBig: true } },
];

assert.deepEqual(groupExportNodes(nodes).map((group) => group.kind), ['session', 'document', 'database']);
const data = defaultDataIds(nodes);
assert.deepEqual([...data], ['doc'], 'too-big data never starts ticked');

// Left-out nodes go to exclude and never carry data; too-big data is never asked for.
const included = new Set(['s1', 'db', 'big']);
const request = buildExportRequest(nodes, included, new Set(['db', 'doc', 'big']), false);
assert.deepEqual(request, { exclude: ['doc'], withData: ['db'], brief: false });
assert.equal(chosenDataBytes(nodes, included, new Set(['db', 'doc'])), 4096);

assert.throws(() => parseSpaceFileText('not json'), /not valid JSON/);
assert.throws(() => parseSpaceFileText('{"format":"other"}'), /not an AI Space space file/);
assert.equal((parseSpaceFileText('{"format":"ai-space/space","version":1}') as { version: number }).version, 1);

assert.deepEqual(summaryLines({
  name: 'X', exported_at: null, notes: [],
  data: { documents: 0, functions: 0, databases: 0, queue_items: 0, brief: false },
  counts: { sessions: 2, documents: 1, containers: 0, links: 1, flows: 0, hubs: 0, queues: 0, triggers: 0, databases: 0, functions: 0, scheduled_agents: 1 },
}), ['2 sessions', '1 document', '1 link', '1 scheduled agent']);

assert.equal(filenameFromDisposition('attachment; filename="My_space.aispace.json"', 'x'), 'My_space.aispace.json');
assert.equal(filenameFromDisposition(null, 'fallback.json'), 'fallback.json');
console.log('space transfer client tests passed');
