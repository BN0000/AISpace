import {
  buildSpaceTree, filterSpaceTree, folderPath, galaxyPinState, isInsideFolder, rootFolderId, type TreeNode,
} from '../src/lib/graph/spaceTree';
import { flattenFolders } from '../src/components/panels/SpaceExplorer';
import { nearestPinnedTab } from '../src/lib/state/pinning';
import type { Tab, TabFolder } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail: unknown = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -> ${JSON.stringify(detail)}` : ''}`);
}

const tab = (id: string, name: string, extra: Partial<Tab> = {}) => ({
  id, name, position: 1, is_general: 0, is_open: 1, context: null, note: null, folder_id: null,
  copilot_project_id: null, copilot_project_path: null, agent_pool_mode: 'all', session_count: 0,
  container_count: 0, agent_ids: [], skill_ids: [], repo_ids: [], created_at: '', ...extra,
}) as Tab;
const folder = (id: string, name: string, parent_id: string | null, position = 1) =>
  ({ id, name, position, is_collapsed: 0, parent_id, created_at: '' }) as TabFolder;

const names = (nodes: TreeNode[]): unknown[] => nodes.map((node) =>
  node.kind === 'space' ? node.tab.name : [node.folder.name, names(node.children)]
);

const folders = [
  folder('work', 'Work', null, 1),
  folder('team', 'Team', 'work', 2),
  folder('home', 'Home', null, 3),
  folder('lost', 'Lost', 'missing', 4),
];
const tabs = [
  tab('loose', 'Loose', { position: 5 }),
  tab('gen', 'General', { is_general: 1, position: 0 }),
  tab('alpha', 'Alpha', { folder_id: 'team' }),
  tab('beta', 'Beta', { folder_id: 'work', is_open: 0 }),
];

console.log('space tree');
const tree = buildSpaceTree(folders, tabs);
check(
  'General first, then folders, then loose spaces; folders nest',
  JSON.stringify(names(tree)) === JSON.stringify([
    'General', ['Work', [['Team', ['Alpha']], 'Beta']], ['Home', []], ['Lost', []], 'Loose',
  ]),
  names(tree)
);
const work = tree.find((node) => node.kind === 'folder' && node.folder.id === 'work');
check('folders count every space below them', work?.kind === 'folder' && work.spaceCount === 2);

const loop = buildSpaceTree([folder('a', 'A', 'b'), folder('b', 'B', 'a')], []);
check('a folder loop in stored data still shows every folder', loop.length === 2);

check(
  'search keeps the path to a matching space',
  JSON.stringify(names(filterSpaceTree(tree, 'alp'))) === JSON.stringify([['Work', [['Team', ['Alpha']]]]])
);
check(
  'search on a folder name keeps all of it',
  JSON.stringify(names(filterSpaceTree(tree, 'team'))) === JSON.stringify([['Work', [['Team', ['Alpha']]]]])
);
check('empty search keeps everything', filterSpaceTree(tree, '  ') === tree);

check('root folder of a nested folder', rootFolderId('team', folders) === 'work');
check('root folder of a top folder is itself', rootFolderId('work', folders) === 'work');
check('no folder has no root', rootFolderId(null, folders) === null);
check('folder path reads top down', folderPath('team', folders).join('/') === 'Work/Team');
check('a folder is inside its parent', isInsideFolder('team', 'work', folders));
check('a folder is not inside its child', !isInsideFolder('work', 'team', folders));
check(
  'move targets list folders in tree order with depth',
  flattenFolders(folders).map(({ folder: f, depth }) => `${depth}${f.name}`).join(',') === '0Work,1Team,0Home,0Lost'
);

check('a galaxy with pinned and unpinned spaces inside is partly pinned', galaxyPinState('work', tabs, folders) === 'partly');
check('a galaxy whose spaces are all pinned is pinned', galaxyPinState('team', tabs, folders) === 'pinned');
check('a galaxy with no spaces is empty', galaxyPinState('home', tabs, folders) === 'empty');
check(
  'a galaxy with only unpinned spaces is unpinned',
  galaxyPinState('work', tabs.map((t) => ({ ...t, is_open: t.is_general ? 1 : 0 })), folders) === 'unpinned'
);
check('leaving a tab goes to the pinned tab before it', nearestPinnedTab(tabs, 'alpha')?.id === 'gen');
check('the pinned tab after is used when none is before', nearestPinnedTab([tabs[2], tabs[0]], 'alpha')?.id === 'loose');

console.log(`\n${total - failed}/${total} space tree checks passed`);
if (failed > 0) process.exit(1);
