# Screenshot harness

This harness creates a safe, repeatable AI Space demo workspace and captures real PNG screenshots from the running app. It never calls session creation, terminal launch, or agent-flow execution endpoints; demo state is seeded directly into an isolated SQLite database and isolated flow/session/workspace directories.

## Run

```bash
npm run screenshots:harness
```

Equivalent explicit steps:

```bash
npm run build
npm run screenshots:seed
npm run screenshots:capture
```

Defaults:

- server port: the first free high port at or above `4310`
- Chrome DevTools port: the first free high port at or above `4410`
- runtime data: `.screenshot-harness/`
- output PNGs: `.screenshot-harness/screenshots/` (not committed)
- viewport: `1600x1000`, `deviceScaleFactor=2`

The capture driver starts `server/dist/index.js` with `CLI_MANAGER_DB_PATH`, `COPILOT_SESSION_STORE_PATH`, `COPILOT_APP_DB_PATH`, `CLI_MANAGER_FLOW_DIR`, `CLI_MANAGER_SESSION_STATE_DIR`, and `CLI_MANAGER_WORKSPACES_DIR` all pointing inside `.screenshot-harness/`. It then prefers the installed Google Chrome (`/Applications/Google Chrome.app`, or `CHROME_PATH`/detected Chrome fallback) through the Chrome DevTools Protocol using the existing `ws` dependency.

Optional overrides:

```bash
npm run screenshots:seed -- --runtime-dir .screenshot-harness
npm run screenshots:capture -- --server-port 4310 --chrome-port 4410 --out-dir .screenshot-harness/screenshots
```

## Seeded UI state

The demo database includes multiple project tabs, every container kind, all context-link relationship types, built-in/custom/merged agents, skills, repositories, shared memory, session activity/timeline data, a project template, and a completed agent flow with run logs plus output artifacts.

## Safety checks

The capture script refuses port `3001`, validates every PNG header and non-uniform pixels, checks that the harness server/Chrome process trees do not spawn `Terminal` or `copilot`, and kills every process it starts by explicit PID when finished.
