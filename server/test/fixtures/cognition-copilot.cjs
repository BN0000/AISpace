#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const prompt = args[args.indexOf('-p') + 1];
if (!args.includes('-p') || !prompt) throw new Error('Missing worker prompt');
if (process.env.CLI_MANAGER_CAPABILITY_TOKEN) throw new Error('Browser capability leaked into worker environment');
if (!fs.existsSync(path.join(process.cwd(), '.github/skills/ai-space-cognition/SKILL.md'))) {
  throw new Error('Worker has no cognition skill');
}
fs.appendFileSync(process.env.COGNITION_TEST_LAUNCH_LOG,
  `${JSON.stringify({ cwd: process.cwd(), args })}\n`);

function finish() {
  if (prompt.includes('COGNITION_TEST_FAIL')) {
    console.error('Deliberate cognition worker failure');
    process.exitCode = 7;
    return;
  }
  console.log('COGNITION_TEST_OK: completed the assigned worker task.');
  console.log('FLOW_RESULT: pass');
}

if (prompt.includes('COGNITION_TEST_DELAY')) setTimeout(finish, 1000);
else finish();
