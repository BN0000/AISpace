import assert from 'node:assert/strict';
import { documentFolderIndex, folderAt, foldLinks } from '../src/lib/graph/docFolders';
import type { ContextLink, DocFolder } from '../src/types';

const folder = (id: string, document_ids: string[]): DocFolder => ({
  id, tab_id: 't', name: id, owner_session_id: null, owner_name: null, auto_file: false,
  position_x: 0, position_y: 0, document_ids, created_at: '', updated_at: '',
});
const link = (id: string, source: string, target: string): ContextLink => ({
  id, source_session_id: source, target_session_id: target, link_type: 'summary',
} as ContextLink);

// Only documents on this map count.
const index = documentFolderIndex([folder('F', ['d1', 'd2', 'gone']), folder('G', ['d3'])], new Set(['d1', 'd2', 'd3', 's']));
assert.deepEqual([...index], [['d1', 'F'], ['d2', 'F'], ['d3', 'G']]);

const { direct, folded } = foldLinks([
  link('a', 's', 'd1'),
  link('b', 's', 'd2'),
  link('c', 'd1', 'd2'),
  link('d', 'd2', 'd3'),
  link('e', 's', 'x'),
  link('f', 'd1', 's'),
], index);
// Plain links stay; two session→doc links into F merge into one line; same-folder links vanish.
assert.deepEqual(direct.map((l) => l.id), ['e']);
assert.deepEqual(folded, [
  { id: 'docfolder:s->F', source: 's', target: 'F', count: 2 },
  { id: 'docfolder:F->G', source: 'F', target: 'G', count: 1 },
  { id: 'docfolder:F->s', source: 'F', target: 's', count: 1 },
]);

const boxes = [{ id: 'A', x: 0, y: 0, width: 100, height: 100 }, { id: 'B', x: 50, y: 50, width: 100, height: 100 }];
assert.equal(folderAt(boxes, { x: 10, y: 10 }), 'A');
assert.equal(folderAt(boxes, { x: 60, y: 60 }), 'B', 'the folder on top wins');
assert.equal(folderAt(boxes, { x: 500, y: 0 }), null);

console.log('doc folders tests passed');
