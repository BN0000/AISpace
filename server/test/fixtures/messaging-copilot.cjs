#!/usr/bin/env node
// Fake Copilot for messaging tests: records each wake and, when asked, replies
// through the real agent messaging API using the session's own token.
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1];
const sessionArg = args.find((arg) => arg.startsWith('--session-id='));
// Scheduled agent runs start a new conversation, so invent its id like Copilot would.
const sessionId = sessionArg
  ? sessionArg.slice('--session-id='.length)
  : (prompt && prompt.includes('SCHED_TEST') ? require('node:crypto').randomUUID() : null);

async function main() {
  // The model list AI Space reads from `copilot help config`.
  if (args[0] === 'help' && args[1] === 'config') {
    process.stdout.write('  `model`: AI model to use.\n    - "test-model-a"\n    - "test-model-b"\n');
    return;
  }
  if (!prompt) throw new Error('Missing prompt');
  if (process.env.CLI_MANAGER_CAPABILITY_TOKEN) throw new Error('Browser capability leaked into wake environment');
  fs.appendFileSync(process.env.MESSAGING_TEST_LAUNCH_LOG, `${JSON.stringify({ cwd: process.cwd(), args, background: process.env.AI_SPACE_BACKGROUND ?? null, aiSpaceApi: process.env.AI_SPACE_API ?? null, aiSpaceToken: !!process.env.AI_SPACE_TOKEN })}\n`);
  const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  emit({ type: 'session.start', data: { sessionId } });

  // Like real Copilot, a model without reasoning effort support refuses to start when one is set.
  const model = args[args.indexOf('--model') + 1];
  if (args.includes('--model') && model.startsWith('no-effort') && args.includes('--reasoning-effort')) {
    console.error(`Error: Model "${model}" does not support reasoning effort configuration (requested: "${args[args.indexOf('--reasoning-effort') + 1]}").`);
    process.exitCode = 1;
    return;
  }

  if (prompt.includes('MSG_TEST_DELAY')) await new Promise((resolve) => setTimeout(resolve, 1500));
  if (prompt.includes('MSG_TEST_FAIL')) {
    console.error('Deliberate wake failure');
    emit({ type: 'result', exitCode: 3 });
    process.exitCode = 3;
    return;
  }

  // Group chat member that chooses silence and ends with no final text.
  if (prompt.includes('HUB_TEST_SILENT_REPORTLESS')) {
    emit({ type: 'result', exitCode: 0 });
    return;
  }
  if (prompt.includes('HUB_TEST_SILENT_EMPTY')) {
    console.error('Error: The model returned an empty response, so the run produced no answer.');
    emit({ type: 'result', exitCode: 1 });
    process.exitCode = 1;
    return;
  }

  // The captain answering from its map panel.
  if (prompt.startsWith('[AI Space captain panel]')) {
    emit({ type: 'tool.execution_start', data: { toolName: 'find_sessions', arguments: { query: 'postgres' } } });
    if (prompt.includes('CAPTAIN_TEST_SLOW')) await new Promise((resolve) => setTimeout(resolve, 10000));
    emit({ type: 'assistant.message', data: { content: '**Alpha** knows about the Postgres pipeline.' } });
    emit({ type: 'result', exitCode: 0 });
    return;
  }

  // A space's scheduled agent writes to every database connected to its card, with the run's own token.
  if (prompt.includes('AGENT_IDENTITY_TEST')) {
    const call = async (route, body) => {
      const response = await fetch(`${process.env.AI_SPACE_API}${route}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Token': process.env.AI_SPACE_TOKEN },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (response.status !== 200) throw new Error(`Agent call failed: ${response.status} ${await response.text()}`);
      return response.json();
    };
    const { databases } = await call('/api/agent/databases');
    for (const database of databases) {
      await call(`/api/agent/databases/${database.id}/query`, { sql: 'CREATE TABLE IF NOT EXISTS notes (body TEXT)' });
      await call(`/api/agent/databases/${database.id}/query`, { sql: 'INSERT INTO notes (body) VALUES (?)', params: [prompt.includes('Why you are running now') ? 'woken' : 'scheduled'] });
    }
  }
  const ids = [...prompt.matchAll(/=== AISPACE-[0-9a-f]{8} Message ([0-9a-f-]{36}) from/g)].map((match) => match[1]);
  if (prompt.includes('MSG_TEST_REPLY') || prompt.includes('MSG_TEST_PINGPONG')) {
    const instructions = fs.readFileSync(path.join(process.cwd(), 'AGENTS.md'), 'utf8');
    const token = instructions.match(/- Access token: `([^`]+)`/)[1];
    const base = fs.readFileSync(process.env.MESSAGING_TEST_BASE_FILE, 'utf8').trim();
    for (const id of ids) {
      const body = prompt.includes('MSG_TEST_PINGPONG') ? 'MSG_TEST_PINGPONG again' : `pong for ${id}`;
      const response = await fetch(`${base}/api/agent/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Token': token },
        body: JSON.stringify({ replyTo: id, body }),
      });
      if (response.status !== 201) throw new Error(`Reply failed: ${response.status} ${await response.text()}`);
    }
  }
  // Group chat: answer every hub post through replyTo, with a new body each time.
  if (prompt.includes('HUB_TEST_PINGPONG')) {
    const instructions = fs.readFileSync(path.join(process.cwd(), 'AGENTS.md'), 'utf8');
    const token = instructions.match(/- Access token: `([^`]+)`/)[1];
    const base = fs.readFileSync(process.env.MESSAGING_TEST_BASE_FILE, 'utf8').trim();
    for (const id of ids) {
      const response = await fetch(`${base}/api/agent/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Token': token },
        body: JSON.stringify({ replyTo: id, body: `HUB_TEST_PINGPONG ${require('node:crypto').randomUUID()}` }),
      });
      if (response.status !== 201 && response.status !== 409) throw new Error(`Hub reply failed: ${response.status} ${await response.text()}`);
    }
  }
  // Queue worker: take items one at a time until the queue is empty, marking each done.
  const queueWork = prompt.match(/Queue "[^"]*" \(queue ([0-9a-f-]{36})\): [^\n]*QUEUE_TEST_WORK/);
  if (queueWork) {
    const instructions = fs.readFileSync(path.join(process.cwd(), 'AGENTS.md'), 'utf8');
    const token = instructions.match(/- Access token: `([^`]+)`/)[1];
    const base = fs.readFileSync(process.env.MESSAGING_TEST_BASE_FILE, 'utf8').trim();
    const call = async (route, body) => {
      const response = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CLI-Manager-Token': token },
        body: JSON.stringify(body ?? {}),
      });
      if (response.status !== 200) throw new Error(`Queue call failed: ${response.status} ${await response.text()}`);
      return response.json();
    };
    for (let i = 0; i < 50; i++) {
      const { item } = await call(`/api/agent/queues/${queueWork[1]}/take`);
      if (!item) break;
      await call(`/api/agent/queues/items/${item.id}/done`, { result: `did ${item.title}` });
    }
  }
  emit({ type: 'assistant.message', data: { content: `Handled ${ids.length} message(s).` } });
  emit({ type: 'result', exitCode: 0 });
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
