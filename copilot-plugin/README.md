# AI Space plugin for GitHub Copilot

Adds an **AI Space** canvas to GitHub Copilot. The canvas shows your AI Space
map in the Copilot side pane, focused on the session that belongs to the
current Copilot conversation. It is the same web page AI Space serves, not a
second UI.

The agent can also use the canvas actions:

| Action | What it does |
|---|---|
| `get_state` | Spaces, sessions (id, name, status), links, and which session is this conversation |
| `read_chat` | Latest chat messages of a session (defaults to this conversation's session) |
| `send_message` | Send a prompt to another session (its terminal, or AI Space runs it in the background) |
| `fork_session` | Fork a session (defaults to this conversation's session) |
| `open_terminal` | Open or focus a session's terminal |
| `open_in_copilot` | Open a session's conversation in the Copilot app |

There is no delete action.

## Install

AI Space must be running (`npm run dev` or `npm start` in the AI Space checkout).

```bash
copilot plugin marketplace add tawfiknasser/cli-manager
copilot plugin install ai-space@ai-space-marketplace
```

Then open the **AI Space** canvas from the Copilot side pane, or ask Copilot to
open it. Pass `{"sessionId": "<AI Space session id>"}` to focus another session.

The canvas uses `http://127.0.0.1:3001`. To use another local AI Space, set
`AI_SPACE_URL` before starting Copilot, for example
`AI_SPACE_URL=http://127.0.0.1:3101 copilot`. Only `127.0.0.1`, `localhost`, and
`[::1]` are accepted.

## How it works

- `extension.json` declares the canvas, so Copilot lists it without starting
  anything. The extension starts the first time the canvas opens.
- The canvas icon is `extensions/ai-space/assets/ai-space.png` (Copilot only
  accepts PNG). The plugin logo is `assets/ai-space.svg`. Both are the AI Space
  logo from `client/src/assets/ai-space-logo.svg`.
- On open it tells AI Space which Copilot conversation is active
  (`/api/copilot-app/sync`), then returns the AI Space page URL with
  `?copilotSessionId=` or `?session=`.
- Actions call the local AI Space API with its local capability header, the
  same handshake the AI Space web page uses.

## Development

```bash
npm run test:plugin            # from the repo root
# or
cd copilot-plugin/extensions/ai-space && npm test && npm run check
```

No dependencies to install. Copilot provides `@microsoft/copilot-sdk` when it
starts the extension. Tests use a fake server and never touch a real AI Space.
