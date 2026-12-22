import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import TabFolderMenu, { FOLDER_MENU_WIDTH, folderMenuPosition } from '../src/components/graph/TabFolderMenu';
import type { Tab, TabFolder } from '../src/types';

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail: unknown = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -> ${JSON.stringify(detail)}` : ''}`);
}

const tab = (id: string, name: string, extra: Partial<Tab> = {}) => ({
  id, name, position: 0, is_general: 0, context: null, note: null, folder_id: 'f1', copilot_project_id: null,
  copilot_project_path: null, agent_pool_mode: 'all', session_count: 0, container_count: 0, agent_ids: [],
  skill_ids: [], repo_ids: [], created_at: '', ...extra,
}) as Tab;
const folder = { id: 'f1', name: 'Work', position: 0, is_collapsed: 0, created_at: '' } as unknown as TabFolder;
const noop = () => {};
const render = (tabs: Tab[], activeTabId: string | null) => renderToStaticMarkup(
  <TabFolderMenu
    folder={folder} tabs={tabs} activeTabId={activeTabId} anchor={{ left: 100, bottom: 36 }}
    editingId={null} draft="" closingId={null} draggingId={null}
    onDraftChange={noop} onStartRename={noop} onCommitRename={noop} onCancelRename={noop} onSelect={noop}
    onNote={noop} onMoveOut={noop} onCloseTab={noop} onUnpinFolder={noop} onRenameFolder={noop} onDeleteFolder={noop}
    onDragStart={noop} onDragEnd={noop} onClose={noop}
  />,
);

console.log('tab folder menu');
check('opens right under the folder', JSON.stringify(folderMenuPosition({ left: 100, bottom: 36 }, 1400)) === '{"left":100,"top":40}');
check('stays inside the window on the right', folderMenuPosition({ left: 1300, bottom: 36 }, 1400).left === 1400 - FOLDER_MENU_WIDTH - 8);
check('stays inside the window on the left', folderMenuPosition({ left: -20, bottom: 36 }, 1400).left === 8);

const markup = render([tab('a', 'Alpha', { session_count: 3 }), tab('b', 'Beta', { note: 'hi' })], 'b');
check('is a menu named after the folder', markup.includes('role="menu"') && markup.includes('aria-label="Tabs in Work"'));
check('lists each tab as a row, in order', markup.indexOf('>Alpha<') > 0 && markup.indexOf('>Alpha<') < markup.indexOf('>Beta<'));
check('marks the open tab', (markup.match(/aria-current="page"/g) ?? []).length === 1 && /aria-current="page"[^>]*>.*?Beta/.test(markup));
check('shows session counts', markup.includes('>3<'));
check('has rename, note, move out and unpin per tab', markup.includes('Rename Alpha') && markup.includes('Edit note for Beta') && markup.includes('Add note to Alpha')
  && markup.includes('Move Alpha out of galaxy') && markup.includes('Unpin Beta'));
check('rename, unpin and delete folder at the bottom', markup.includes('Rename galaxy') && markup.includes('Unpin galaxy') && markup.includes('Delete galaxy'));
check('empty folder explains how to add tabs', render([], null).includes('Drag a tab onto the galaxy'));

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
