# AI Space

A space for agentic AI work.

AI Space is a full framework for you and for AI to use. Every AI session
(GitHub Copilot CLI or Claude Code) is a node on a graph. You and your agents work
in the same space: create sessions, connect them, group them, give them roles
and tools, and let them work together.

![The AI Space graph: sessions, a plan document, containers, a group chat, a queue, a trigger and a boundary, with the Lead session's chat open](docs/screenshots/graph.png)

## Why

Complex and advanced agentic and AI work doesn't fit in one chat. You need a
dynamic graph, the right context, the right tools and skills, the right semantic
relationships between agents or AI sessions, and a way to work together. AI Space
gives you all of that in one place:

- **For you and for AI.** You shape the work on the graph. Agents can do the same
  through an API: start workers, fork themselves, write documents and talk in
  group chats.
- **Made for complex work.** Split a big task across agents, share only the
  context each one needs, review the results, and keep sensitive data behind
  boundaries.
- **Flexible and customizable.** Build your own setup from simple parts:
  sessions, links, containers, documents, group chats, queues, triggers,
  databases, agents and plugins.

![The "Review panel (voting)" agentic pattern: one agent collects the change, three reviewers check it in parallel, and a judge gives the verdict, run as an Agent Flow](docs/screenshots/agentic-pattern.png)

## Features

- **Context links**: share a summary, the full history, or a worktree between
  sessions, add your own custom semantic relationship with a name and
  instructions, or block sharing with a boundary.
- **Containers**: group sessions to share context, skills, agents or memory.
- **Forks and timeline**: fork a session from any point in its conversation.
- **Agents and plugins**: give a session a role, agents and Copilot plugins.
- **Teamwork**: messages between sessions, group chats and an agent teams implementation.
- **Automation**: agent flows, scheduled agents, queues, triggers and hooks
  (webhooks, file changes, new GitHub PRs, command output).
- **Documents**: Markdown nodes on the graph that people and agents can edit and review.
- **Agent API**: sessions can read their context and change the graph through a
  token-scoped API and the skills in [`.github/skills`](.github/skills).
- **Copilot canvas**: an optional plugin that shows the graph inside GitHub Copilot.

![Reviewing a document: comment on any line, the AI answers in the thread, and you keep the discussion going](docs/screenshots/document-review.png)

The full feature guide is in [docs/guide.md](docs/guide.md).

## Requirements

- Node.js 20 or newer
- At least one AI CLI on your `PATH`; you pick one per session:
  - [GitHub Copilot CLI](https://github.com/github/copilot-cli) (`copilot`): supports everything.
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`): runs in a terminal on
    this computer. Background runs (agent flows, scheduled agents, workers, auto-replies
    to messages) and remote machines need Copilot CLI for now.
- macOS (Terminal.app), Windows (Windows Terminal), or Linux (GNOME Terminal,
  Xfce Terminal, MATE Terminal, Konsole or xterm; desktop notifications use
  `notify-send`) to open session terminals

## Quick start

```bash
npm install && (cd server && npm install) && (cd client && npm install)
npm run dev
```

Open http://localhost:5173. The API runs on port 3001 and listens only on
`127.0.0.1`.

### Install as a command

```bash
npm run package                            # creates release/aispace-cli-<version>.tgz
npm install -g release/aispace-cli-<version>.tgz
aispace                                    # starts AI Space and opens your browser
```

Run `aispace --help` for options. The installed command keeps its data in `~/.aispace`.

### GitHub Copilot plugin (optional)

```bash
copilot plugin marketplace add tawfiknasser/cli-manager
copilot plugin install ai-space@ai-space-marketplace
```

See [copilot-plugin/README.md](copilot-plugin/README.md).

## Tests

```bash
npm test               # server and client tests
npm run test:plugin    # Copilot plugin tests
```

## License

[Apache License 2.0](LICENSE)
