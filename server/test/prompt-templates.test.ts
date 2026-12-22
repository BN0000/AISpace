import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-manager-prompt-templates-'));
process.env.CLI_MANAGER_DB_PATH = path.join(TMP, 'test.db');

const { closeDb } = require('../src/db/db');
const pt = require('../src/instructions/prompt-templates');

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  total++;
  if (!ok) failed++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail !== undefined ? ` -> ${JSON.stringify(detail)}` : ''}`);
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/prompt-templates', pt.promptTemplatesRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/prompt-templates`;
  const call = async (route: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${base}${route}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: res.status, json: res.status === 204 ? null : await res.json() as any };
  };

  try {
    console.log('prompt templates API');
    const review = await call('', 'POST', { name: '  PR\nreview  ', body: 'Review {{pr}}\r\nin {{repo}}\u0007' });
    check('create cleans the name and body', review.status === 201 && review.json.name === 'PR review'
      && review.json.body === 'Review {{pr}}\nin {{repo}}' && review.json.useCount === 0, review);
    const fix = await call('', 'POST', { name: 'Fix build', body: 'Fix the failing build.' });
    check('second template is created', fix.status === 201, fix);
    check('names are unique, ignoring case', (await call('', 'POST', { name: 'pr REVIEW', body: 'x' })).status === 409);
    check('empty name is refused', (await call('', 'POST', { name: '  ', body: 'x' })).status === 400);
    check('empty body is refused', (await call('', 'POST', { name: 'Blank', body: ' \n ' })).status === 400);
    check('too long a body is refused', (await call('', 'POST', { name: 'Huge', body: 'x'.repeat(pt.MAX_TEMPLATE_BODY + 1) })).status === 400);

    const used = await call(`/${fix.json.id}/use`, 'POST');
    check('use counts up', used.status === 200 && used.json.useCount === 1 && !!used.json.lastUsedAt, used);
    const listed = await call('');
    check('most used comes first', listed.json.templates.map((t: any) => t.name).join(',') === 'Fix build,PR review', listed.json);

    const renamed = await call(`/${review.json.id}`, 'PATCH', { name: 'Review a PR' });
    check('rename keeps the body', renamed.status === 200 && renamed.json.name === 'Review a PR' && renamed.json.body === review.json.body, renamed);
    check('renaming onto another name is refused', (await call(`/${review.json.id}`, 'PATCH', { name: 'FIX BUILD' })).status === 409);
    check('changing only the case of its own name is fine', (await call(`/${review.json.id}`, 'PATCH', { name: 'review a pr' })).status === 200);
    const edited = await call(`/${fix.json.id}`, 'PATCH', { body: 'Fix {{what}}.' });
    check('body can be edited', edited.json.body === 'Fix {{what}}.' && edited.json.name === 'Fix build', edited);

    check('delete works', (await call(`/${fix.json.id}`, 'DELETE')).status === 204);
    check('deleted template is gone', (await call('')).json.templates.length === 1);
    check('missing template is 404', (await call(`/${fix.json.id}`, 'PATCH', { body: 'x' })).status === 404
      && (await call(`/${fix.json.id}/use`, 'POST')).status === 404);
  } finally {
    server.close();
    closeDb?.();
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  console.log(`\n${total - failed}/${total} passed`);
  if (failed) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
