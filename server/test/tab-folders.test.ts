import fs from 'fs';
import path from 'path';

const root = path.join(process.cwd(), `.test-data-tab-folders-${process.pid}`);
fs.mkdirSync(root, { recursive: true });
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'tab-folders.db');

const {
  createTab,
  createTabFolder,
  deleteTabFolder,
  getAllTabFolders,
  getAllTabs,
  getGeneralTabId,
  moveTabFolder,
  renameTabFolder,
  reorderTabFolders,
  setTabFolder,
  setTabFolderCollapsed,
  setTabFolderPinned,
  setTabOpen,
} = require('../src/projects/tabs');

let failed = 0;
let total = 0;

function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

function main() {
  const generalId = getGeneralTabId();
  const alpha = createTab('Alpha');
  const beta = createTab('Beta');
  const folder = createTabFolder('Frontend');

  check('folders can be created', folder.name === 'Frontend' && folder.is_collapsed === 0);

  const renamed = renameTabFolder(folder.id, 'Client');
  check('folders can be renamed', renamed !== 'not_found' && renamed.name === 'Client');

  const collapsed = setTabFolderCollapsed(folder.id, true);
  check('folders can be collapsed', collapsed !== 'not_found' && collapsed.is_collapsed === 1);

  const assigned = setTabFolder(alpha.id, folder.id);
  check(
    'tabs can be assigned to folders',
    assigned !== 'not_found' &&
      assigned !== 'unknown_folder' &&
      assigned !== 'general_is_fixed' &&
      assigned.folder_id === folder.id
  );

  const unassigned = setTabFolder(alpha.id, null);
  check(
    'tabs can be unassigned from folders',
    unassigned !== 'not_found' &&
      unassigned !== 'unknown_folder' &&
      unassigned !== 'general_is_fixed' &&
      unassigned.folder_id === null
  );

  setTabFolder(alpha.id, folder.id);
  setTabFolder(beta.id, folder.id);
  const freshAlpha = getAllTabs().find((tab: any) => tab.id === alpha.id);
  check('folder assignment persists across fresh tab reads', freshAlpha?.folder_id === folder.id);

  const other = createTabFolder('Backend');
  const reordered = reorderTabFolders([other.id, folder.id]);
  check(
    'folders can be reordered',
    Array.isArray(reordered) && reordered[0]?.id === other.id && reordered[1]?.id === folder.id
  );

  const generalAssignment = setTabFolder(generalId, other.id);
  check('General cannot be moved into a folder', generalAssignment === 'general_is_fixed');

  const afterDelete = deleteTabFolder(folder.id);
  const remainingAlpha = getAllTabs().find((tab: any) => tab.id === alpha.id);
  const remainingBeta = getAllTabs().find((tab: any) => tab.id === beta.id);
  check(
    'deleting a folder preserves its tabs and clears folder_id',
    Array.isArray(afterDelete) &&
      remainingAlpha?.folder_id === null &&
      remainingBeta?.folder_id === null &&
      !!remainingAlpha &&
      !!remainingBeta
  );

  check(
    'deleted folders do not reappear in fresh folder reads',
    !getAllTabFolders().some((item: any) => item.id === folder.id)
  );

  // Nested folders, like a file system.
  const work = createTabFolder('Work');
  const team = createTabFolder('Team', work.id);
  const deep = createTabFolder('Deep', team.id);
  check('folders can be created inside a folder', team.parent_id === work.id && deep.parent_id === team.id);
  check('a folder needs an existing parent', createTabFolder('Lost', 'missing') === 'unknown_folder');
  check('a folder cannot move inside itself', moveTabFolder(work.id, work.id) === 'cycle');
  check('a folder cannot move inside its own child', moveTabFolder(work.id, deep.id) === 'cycle');
  const movedUp = moveTabFolder(deep.id, null);
  check('a folder can move to the top level', movedUp.parent_id === null);
  moveTabFolder(deep.id, team.id);

  const inside = createTab('Inside', team.id);
  check('a space can be created inside a folder', inside.folder_id === team.id);
  deleteTabFolder(team.id);
  const foldersNow = getAllTabFolders();
  check(
    'deleting a folder moves its folders and spaces up one level',
    foldersNow.find((item: any) => item.id === deep.id)?.parent_id === work.id &&
      getAllTabs().find((tab: any) => tab.id === inside.id)?.folder_id === work.id
  );

  // Open and closed spaces.
  check('new spaces are open', inside.is_open === 1);
  const closed = setTabOpen(inside.id, false);
  check('a space can be closed and still exists', closed.is_open === 0 && getAllTabs().some((tab: any) => tab.id === inside.id));
  check('a closed space can be opened again', setTabOpen(inside.id, true).is_open === 1);
  check('General is always open', setTabOpen(generalId, false) === 'general_is_fixed');

  // Pinning a whole galaxy reaches spaces in its sub-galaxies too.
  const galaxy = createTabFolder('Galaxy');
  const sub = createTabFolder('Sub', galaxy.id);
  const top = createTab('Top', galaxy.id);
  const nested = createTab('Nested', sub.id);
  const outside = createTab('Outside');
  const unpinned = setTabFolderPinned(galaxy.id, false);
  const isOpen = (id: string) => getAllTabs().find((tab: any) => tab.id === id)?.is_open;
  check(
    'unpinning a galaxy unpins every space inside it, nested too',
    isOpen(top.id) === 0 && isOpen(nested.id) === 0 && unpinned.length === 2
  );
  check('unpinning a galaxy leaves other spaces alone', isOpen(outside.id) === 1);
  setTabOpen(nested.id, true);
  const repinned = setTabFolderPinned(galaxy.id, true);
  check(
    'pinning a galaxy pins every space inside and reports only the changed ones',
    isOpen(top.id) === 1 && isOpen(nested.id) === 1 && repinned.length === 1 && repinned[0].id === top.id
  );
  check('pinning an unknown galaxy is not found', setTabFolderPinned('missing', true) === 'not_found');
}

try {
  main();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${total - failed}/${total} tab folder checks passed`);
  if (failed > 0) process.exit(1);
} catch (error) {
  fs.rmSync(root, { recursive: true, force: true });
  console.error(error);
  process.exit(1);
}
