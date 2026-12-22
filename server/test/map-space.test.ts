import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-map-space-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { getDb, closeDb } = require('../src/db/db');
const { createSession, forkSession, getSession } = require('../src/nodes/sessions/sessions');
const { createContainer, setSessionContainer } = require('../src/relationships/containers');
const { createTab } = require('../src/projects/tabs');
const { nodePositionBeside } = require('../src/agents/cognition');
const { findFreeSpot } = require('../src/projects/map-space');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? ` -> ${detail}` : ''}`);
}

type Rect = { x: number; y: number; width: number; height: number };
const card = (x: number, y: number): Rect => ({ x, y, width: 240, height: 140 });
const hits = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const at = (id: string) => { const s = getSession(id); return card(s.position_x, s.position_y); };
const db = getDb();

// A crowded row: the spot to the right of the source is taken, and so is the one under it.
const tab = createTab('Crowded');
const source = createSession({ name: 'Source', posX: 0, posY: 0, tabId: tab.id });
const right = createSession({ name: 'Right', posX: 300, posY: 0, tabId: tab.id });
const below = createSession({ name: 'Below', posX: 0, posY: 200, tabId: tab.id });
const farRight = createSession({ name: 'Far right', posX: 600, posY: 0, tabId: tab.id });
const others = [source, right, below, farRight].map((s: any) => at(s.id));

const fork = forkSession(source.id)!;
const forkRect = at(fork.session.id);
check('fork overlaps no card on a crowded map', !others.some((o) => hits(forkRect, o)), JSON.stringify(forkRect));
check('fork stays near its source',
  Math.abs(forkRect.x) <= 700 && Math.abs(forkRect.y) <= 700, JSON.stringify(forkRect));

const second = forkSession(source.id)!;
check('a second fork overlaps neither the first fork nor other cards',
  ![...others, forkRect].some((o) => hits(at(second.session.id), o)), JSON.stringify(at(second.session.id)));

// An agent-created node keeps clear of cards and of containers it does not belong to.
const foreign = createContainer('Someone else', 'context', { position_x: 300, position_y: 300, width: 600, height: 400 }, tab.id);
const spot = nodePositionBeside(getSession(source.id));
const spotRect = card(spot.posX, spot.posY);
const all = [source, right, below, farRight, fork.session, second.session].map((s: any) => at(s.id));
check('agent-created node overlaps no card', !all.some((o) => hits(spotRect, o)), JSON.stringify(spot));
check('agent-created node stays out of other containers',
  !hits(spotRect, { x: foreign.position_x, y: foreign.position_y, width: foreign.width, height: foreign.height }), JSON.stringify(spot));
const doc = nodePositionBeside(getSession(source.id), 'document');
check('agent-created document overlaps no card', !all.some((o) => hits({ ...card(doc.posX, doc.posY), height: 180 }, o)), JSON.stringify(doc));

// A fork inside a full container stays inside, and the container grows to make room.
const boxTab = createTab('Box');
const box = createContainer('Team', 'context', { position_x: 0, position_y: 0, width: 600, height: 240 }, boxTab.id);
const a = createSession({ name: 'A', posX: 30, posY: 50, tabId: boxTab.id });
const b = createSession({ name: 'B', posX: 320, posY: 50, tabId: boxTab.id });
setSessionContainer(a.id, box.id);
setSessionContainer(b.id, box.id);
const boxed = forkSession(a.id)!;
const grown = db.prepare('SELECT position_x, position_y, width, height FROM containers WHERE id = ?').get(box.id);
const boxedRect = at(boxed.session.id);
check('fork in a full container stays a member', boxed.session.container_id === box.id);
check('fork in a full container overlaps neither member',
  !hits(boxedRect, at(a.id)) && !hits(boxedRect, at(b.id)), JSON.stringify(boxedRect));
check('full container grows so the fork sits inside it',
  grown.height > 240 && boxedRect.x >= grown.position_x && boxedRect.y >= grown.position_y
  && boxedRect.x + boxedRect.width <= grown.position_x + grown.width
  && boxedRect.y + boxedRect.height <= grown.position_y + grown.height,
  JSON.stringify({ grown, boxedRect }));

// A spot is found even when the preferred place is already taken (used for teammates).
const teamTab = createTab('Team');
const taken = createSession({ name: 'Taken', posX: 1000, posY: 1000, tabId: teamTab.id });
const mate = findFreeSpot({ tabId: teamTab.id, near: { x: 1000, y: 1000 } });
check('a taken spot moves to a free one', !!mate && !hits(card(mate.posX, mate.posY), at(taken.id)), JSON.stringify(mate));
const empty = findFreeSpot({ tabId: teamTab.id, near: { x: 3000, y: 3000 } });
check('an empty spot is used as is', empty?.posX === 3000 && empty?.posY === 3000, JSON.stringify(empty));

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} map placement checks passed`);
if (failed) process.exit(1);
