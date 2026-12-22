#!/usr/bin/env node
// Fake Copilot that the AI Space runner starts on the "remote machine".
// It checks the files it was given and calls AI Space back through the runner.
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('fake-copilot 0.0.1');
  process.exit(0);
}
// Without -p it is an interactive window: it stays open until the test
// "closes" it by creating CLOSE_TERMINAL in its folder.
const interactive = !args.includes('-p');
const flag = interactive ? '-i' : '-p';
const prompt = args.includes(flag) ? args[args.indexOf(flag) + 1] : '';

/** Writes the conversation the way Copilot does, so the runner can send it back. */
function recordConversation() {
  if (!process.env.COPILOT_HOME) return;
  const fixed = args.map((arg) => /^--session-id=(.+)$/.exec(arg)?.[1]).find(Boolean);
  const id = fixed || require('node:crypto').randomUUID();
  const dir = path.join(process.env.COPILOT_HOME, 'session-state', id);
  fs.mkdirSync(dir, { recursive: true });
  const yaml = path.join(dir, 'workspace.yaml');
  if (!fs.existsSync(yaml)) fs.writeFileSync(yaml, `id: ${id}\ncwd: ${process.cwd()}\nname: |-\n  Remote chat ${interactive ? 'terminal' : 'run'}\n  second line\n`);
  const at = () => new Date().toISOString();
  const event = (type, data) => JSON.stringify({ type, data, id: require('node:crypto').randomUUID(), timestamp: at(), parentId: null });
  const answer = `remote answer to ${prompt.replace(/\s+/g, ' ').slice(0, 40)}`;
  fs.appendFileSync(path.join(dir, 'events.jsonl'), [
    event('session.start', { sessionId: id }),
    event('user.message', { content: prompt || '(no prompt)' }),
    event('user.message', { content: 'SKILL_TEXT injected', source: 'skill-example' }),
    event('assistant.message', { content: 'SUBAGENT_TEXT', parentToolCallId: 'tool-1' }),
    event('tool.execution_complete', { result: 'x'.repeat(5000) }),
    event('assistant.message', { content: '' }),
    event('assistant.message', { content: answer }),
  ].join('\n') + '\n');
  if (prompt.includes('REMOTE_CHECKPOINT')) {
    fs.mkdirSync(path.join(dir, 'checkpoints'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'checkpoints', '001-remote-work.md'),
      '<overview>\nRemote overview text\n</overview>\n<work_done>\nRemote work done text\n</work_done>\n');
  }
  return id;
}

async function main() {
  const conversation = recordConversation();
  const instructions = fs.readFileSync(path.join(process.cwd(), 'AGENTS.md'), 'utf8');
  const token = instructions.match(/- Access token: `([^`]+)`/)[1];
  const api = process.env.AI_SPACE_API;
  const call = (route, method = 'GET', body) => fetch(`${api}${route}`, {
    method,
    headers: { 'X-CLI-Manager-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const whoami = await call('/api/agent/whoami');
  fs.appendFileSync(process.env.REMOTE_TEST_LOG, `${JSON.stringify({
    pid: process.pid, cwd: process.cwd(), args, interactive, conversation, whoami: whoami.status === 200 ? await whoami.json() : whoami.status,
    leftovers: /\{\{AI_SPACE_/.test(instructions + args.join(' ')),
    whereYouRun: instructions.includes('## Where you run'),
    mentionsApi: instructions.includes(api),
  })}\n`);
  if (interactive) {
    const close = path.join(process.cwd(), 'CLOSE_TERMINAL');
    while (!fs.existsSync(close)) await new Promise((resolve) => setTimeout(resolve, 100));
    fs.rmSync(close);
    return;
  }
  console.log(JSON.stringify({ type: 'assistant.message', data: { content: 'remote hello' } }));

  if (prompt.includes('REMOTE_TEST_SLEEP')) await new Promise((resolve) => setTimeout(resolve, 60_000));
  const ids = [...prompt.matchAll(/=== AISPACE-[0-9a-f]{8} Message ([0-9a-f-]{36}) from/g)].map((match) => match[1]);
  for (const id of ids) {
    const reply = await call('/api/agent/messages', 'POST', { replyTo: id, body: `remote pong for ${id}` });
    if (reply.status !== 201) throw new Error(`Reply failed: ${reply.status} ${await reply.text()}`);
  }
  console.log('REMOTE_TEST_OK');
  console.log('FLOW_RESULT: pass');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
