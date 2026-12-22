import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-links-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { getDb, closeDb } = require('../src/db/db');
const { createSession } = require('../src/nodes/sessions/sessions');
const { createContextLink, getAllContextLinks } = require('../src/relationships/context');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const source = createSession('Source');
const target = createSession('Target');
const history = createContextLink(source.id, target.id, 'full_history');
const summary = createContextLink(source.id, target.id, 'summary');
const reverse = createContextLink(target.id, source.id, 'boundary');
const duplicate = createContextLink(source.id, target.id, 'summary');
const links = getAllContextLinks();

check('different relationship types coexist in one direction',
  links.some((link: any) => link.id === history.link.id) &&
  links.some((link: any) => link.id === summary.link.id));
check('the reverse direction remains independent',
  links.some((link: any) => link.id === reverse.link.id));
check('repeating the same relationship is idempotent',
  duplicate.created === false && duplicate.link.id === summary.link.id);
check('only three distinct rows were stored', links.length === 3);

const tableSql = getDb().prepare(
  "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'context_links'"
).get().sql as string;
check('schema uniqueness includes relationship type and custom name',
  /UNIQUE\s*\(\s*source_session_id\s*,\s*target_session_id\s*,\s*link_type\s*,\s*custom_name\s*\)/i.test(tableSql));

closeDb();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} context link checks passed`);
process.exit(failed === 0 ? 0 : 1);
