#!/usr/bin/env node
// Quiet fake Copilot for the codespace tests: it calls AI Space back through the
// runner (proving the tunnel works), records the launch, and posts nothing.
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('codespace-copilot 0.0.1'); process.exit(0); }

async function main() {
  const instructions = fs.readFileSync(path.join(process.cwd(), 'AGENTS.md'), 'utf8');
  const token = instructions.match(/- Access token: `([^`]+)`/)[1];
  const whoami = await fetch(`${process.env.AI_SPACE_API}/api/agent/whoami`, { headers: { 'X-CLI-Manager-Token': token } });
  fs.appendFileSync(process.env.REMOTE_TEST_LOG, `${JSON.stringify({
    pid: process.pid, cwd: process.cwd(), args, whoami: whoami.status === 200 ? await whoami.json() : whoami.status,
  })}\n`);
  console.log('done');
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
