import type { SessionCli } from '../../types';

export const SESSION_CLI_OPTIONS: { value: SessionCli; label: string; description: string }[] = [
  { value: 'copilot', label: 'GitHub Copilot CLI', description: 'The default. Works everywhere in AI Space.' },
  {
    value: 'claude',
    label: 'Claude Code',
    description: 'Runs on this computer. Install it and sign in first. No background messages or flows yet.',
  },
  { value: 'codex', label: 'OpenAI Codex CLI', description: 'Local Linux terminal. Uses your ChatGPT login. No background messages or flows.' },
];

export function sessionCliLabel(cli: SessionCli | undefined | null): string {
  return cli === 'codex' ? 'OpenAI Codex CLI' : cli === 'claude' ? 'Claude Code' : 'GitHub Copilot CLI';
}
