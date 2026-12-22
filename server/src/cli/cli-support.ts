/** What AI Space can and cannot do yet for sessions that run Claude Code. */

export const CLAUDE_REMOTE_UNSUPPORTED =
  'Claude Code sessions run on this computer only for now. Pick "This computer", or use GitHub Copilot CLI for this session.';

export const CLAUDE_BACKGROUND_UNSUPPORTED =
  'This session uses Claude Code, which AI Space cannot run in the background yet. ' +
  'Open its terminal; with the message listener running there, it hears messages right away.';

export const CLAUDE_FLOW_UNSUPPORTED =
  'Agent flows can run only GitHub Copilot CLI sessions for now. This session uses Claude Code.';

export const CLI_LOCKED =
  'The CLI can only be changed before the session starts its first conversation. Fork it or create a new session to use another CLI.';
