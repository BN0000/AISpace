import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-space-claude-'));
process.env.CLI_MANAGER_DB_PATH = path.join(root, 'claude.db');
process.env.CLI_MANAGER_WORKSPACES_DIR = path.join(root, 'ws');
process.env.CLI_MANAGER_DATABASES_DIR = path.join(root, 'databases');
process.env.CLI_MANAGER_SCHEDULED_AGENTS_DIR = path.join(root, 'sched');
process.env.CLI_MANAGER_REMOTE_HISTORY_PATH = path.join(root, 'remote-history.db');
process.env.COPILOT_SESSION_STORE_PATH = path.join(root, 'missing-copilot-store.db');
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-home');

const { getDb } = require('../src/db/db');
const { createSession, forkSession, getSession, updateSession, isCliLocked } = require('../src/nodes/sessions/sessions');
const { createMachine, setSessionMachine } = require('../src/machines/machines');
const { buildClaudeLaunchArgs, buildClaudeLaunchCommand, buildClaudePermissionArgs, claudeModelArgs } = require('../src/nodes/sessions/terminal-status');
const { parseClaudeTranscript, isClaudeTurnRunning, claudeConversationExists } = require('../src/cli/claude-history');
const { getCopilotSessionTurns, getCopilotSessionSummary } = require('../src/cli/copilot-store');
const { prepareSessionWorkspace } = require('../src/nodes/sessions/session-workspace');
const { buildWakeArgs } = require('../src/teamwork/messaging');
const { buildAgentFlowCopilotArgs } = require('../src/automation/agent-flows');

const ID = '11111111-2222-4333-8444-555555555555';
const line = (value: unknown) => JSON.stringify(value);

function transcript(): string {
  return [
    line({ type: 'summary', summary: 'Fix the login bug' }),
    line({ type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: internal' }, timestamp: '2026-01-01T00:00:00Z' }),
    line({ type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' }, timestamp: '2026-01-01T00:00:01Z' }),
    line({ type: 'user', message: { role: 'user', content: 'Why does login fail?' }, timestamp: '2026-01-01T00:00:02Z' }),
    line({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] } }),
    line({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Let me look.' }] } }),
    line({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }], stop_reason: 'tool_use' } }),
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'file' }] } }),
    line({ type: 'assistant', isSidechain: true, message: { id: 'sub', role: 'assistant', content: [{ type: 'text', text: 'sub-agent noise' }] } }),
    line({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'The token expired.' }], stop_reason: 'end_turn' } }),
    line({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'The token expired.' }], stop_reason: 'end_turn' } }),
    '{not json',
    line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Thanks' }] }, timestamp: '2026-01-01T00:01:00Z' }),
  ].join('\n');
}

async function main() {
  getDb();

  // Launch arguments: a new conversation gets --session-id, an existing one --resume.
  assert.deepEqual(
    buildClaudeLaunchArgs({ conversationId: ID, resume: false, agentSlug: 'coder', initialPrompt: '--hi', modelArgs: ['--model', 'opus'] }),
    ['--session-id', ID, '--agent', 'coder', '--model', 'opus', '--', '--hi'],
  );
  assert.deepEqual(buildClaudeLaunchArgs({ conversationId: ID, resume: true, agentSlug: 'coder' }), ['--resume', ID]);
  assert.throws(() => buildClaudeLaunchArgs({ conversationId: 'not-a-uuid', resume: false }), /UUID/);
  assert.match(buildClaudeLaunchCommand({ conversationId: ID, resume: false, initialPrompt: "it's" }), /^'?claude'? .*'it'\\''s'$/);

  // Permission levels map to Claude flags.
  assert.deepEqual(buildClaudePermissionArgs({ mode: 'ask', noAskUser: false }), []);
  assert.throws(() => buildClaudePermissionArgs({ mode: 'ask', noAskUser: false }, { nonInteractive: true }), /unattended/);
  assert.deepEqual(buildClaudePermissionArgs({ mode: 'assisted', noAskUser: false }), ['--permission-mode', 'auto']);
  assert.deepEqual(
    buildClaudePermissionArgs({ mode: 'workspace_tools', noAskUser: true, allowedPaths: ['/a', '/b'], allowedUrls: ['https://example.com/x'] }),
    ['--permission-mode', 'acceptEdits', '--add-dir', '/a', '/b', '--allowedTools', 'WebFetch(domain:example.com)'],
  );
  assert.deepEqual(
    buildClaudePermissionArgs({ mode: 'workspace_tools_network', noAskUser: false, allowedUrls: ['example.com'] }),
    ['--permission-mode', 'acceptEdits', '--allowedTools', 'WebFetch', 'WebSearch'],
  );
  assert.deepEqual(
    buildClaudePermissionArgs({ mode: 'full_access', noAskUser: false, allowedPaths: ['/a'] }),
    ['--dangerously-skip-permissions'],
  );

  // Only Claude models pass through.
  assert.deepEqual(claudeModelArgs({ model: 'claude-opus-4.5', reasoning_effort: 'high' }), ['--model', 'claude-opus-4-5', '--effort', 'high']);
  assert.deepEqual(claudeModelArgs({ model: 'gpt-5', reasoning_effort: 'none' }), []);

  // Transcript parsing: wrappers, meta, sidechains, tool results and duplicates are left out.
  const now = Date.parse('2026-01-01T00:02:00Z');
  const parsed = parseClaudeTranscript(transcript(), now - 1000, now);
  assert.equal(parsed.title, 'Fix the login bug');
  assert.deepEqual(parsed.turns.map((turn: any) => [turn.user_message, turn.assistant_response]), [
    ['Why does login fail?', 'Let me look.\n\nThe token expired.'],
    ['Thanks', null],
  ]);
  assert.equal(parsed.last, 'prompt');
  assert.equal(parsed.working, true);
  assert.equal(parseClaudeTranscript(transcript(), now - 11 * 60_000, now).working, false, 'stale files are not working');
  const finished = transcript().split('\n').slice(0, -1).join('\n');
  assert.equal(parseClaudeTranscript(finished, now - 1000, now).working, false, 'end_turn ends the turn');
  const toolRunning = transcript().split('\n').slice(0, 8).join('\n');
  assert.equal(parseClaudeTranscript(toolRunning, now - 1000, now).working, true, 'waiting on a tool result');

  // Copilot-shaped history reads fall back to the Claude transcript.
  const projectDir = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', '-tmp-ws');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, `${ID}.jsonl`), finished);
  assert.equal(claudeConversationExists(ID), true);
  const turns = getCopilotSessionTurns(ID);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].assistant_response, 'Let me look.\n\nThe token expired.');
  assert.match(getCopilotSessionSummary(ID), /Fix the login bug|login/i);
  assert.equal(isClaudeTurnRunning(ID), false);

  // Sessions default to Copilot; Claude is stored and copied by fork.
  const copilot = createSession({ name: 'Default' });
  assert.equal(getSession(copilot.id).cli, 'copilot');
  const claude = createSession({ name: 'Claude', cli: 'claude' });
  assert.equal(getSession(claude.id).cli, 'claude');
  const fork = forkSession(claude.id);
  assert.equal(getSession(fork.id ?? fork.session?.id).cli, 'claude');
  assert.throws(() => getDb().prepare("UPDATE sessions SET cli = 'unknown' WHERE id = ?").run(copilot.id), /CHECK/);

  // Claude reads CLAUDE.md and .claude/; Copilot sessions do not get them.
  const agents = [{ name: 'Coder', description: 'Writes "code"', role: 'primary', persona: 'You write code.' }];
  const ws = prepareSessionWorkspace(claude.id, 'Claude', agents, 'token', { cli: 'claude' });
  assert.match(fs.readFileSync(path.join(ws, 'CLAUDE.md'), 'utf8'), /@\.github\/copilot-instructions\.md/);
  assert.match(fs.readFileSync(path.join(ws, '.claude', 'agents', 'coder.md'), 'utf8'), /^---\nname: coder\n/);
  assert.ok(fs.existsSync(path.join(ws, '.claude', 'skills', 'ai-space-messages', 'SKILL.md')));
  prepareSessionWorkspace(claude.id, 'Claude', agents, 'token', { cli: 'copilot' });
  assert.equal(fs.existsSync(path.join(ws, 'CLAUDE.md')), false);
  assert.equal(fs.existsSync(path.join(ws, '.claude', 'agents')), false);
  assert.equal(fs.existsSync(path.join(ws, '.claude', 'skills')), false);

  // The CLI locks only once a conversation exists; for Claude that means a saved transcript.
  assert.equal(isCliLocked({ cli: 'copilot', copilot_session_id: null }), false);
  assert.equal(isCliLocked({ cli: 'copilot', copilot_session_id: 'x' }), true);
  assert.equal(isCliLocked({ cli: 'claude', copilot_session_id: '99999999-2222-4333-8444-555555555555' }), false);
  assert.equal(isCliLocked({ cli: 'claude', copilot_session_id: ID }), true);
  updateSession(claude.id, { copilot_session_id: ID });
  assert.equal(getSession(claude.id).cli_locked, true);
  updateSession(claude.id, { copilot_session_id: null });

  // No path puts a Claude session on another machine.
  const { machine } = createMachine('Box');
  updateSession(claude.id, { permission_mode: 'workspace_tools' });
  assert.throws(() => setSessionMachine(claude.id, machine.id), /this computer only/);
  setSessionMachine(copilot.id, machine.id, 'workspace_tools');

  // Background wakes and flows stay on Copilot for now.
  updateSession(claude.id, { permission_mode: 'workspace_tools' });
  const withAgents = { ...getSession(claude.id), agents: [] };
  assert.throws(() => buildWakeArgs(withAgents, 'hi', ID), /Claude Code/);
  assert.throws(() => buildAgentFlowCopilotArgs(withAgents, 'hi'), /Claude Code/);

  fs.rmSync(root, { recursive: true, force: true });
  console.log('claude-cli tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
