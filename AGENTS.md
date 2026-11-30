# opencode-resume

OpenCode desktop plugin (v2.3). After an interrupted turn, the empty composer's
send button becomes a Resume button. For openai-compatible providers
(llama-server) it continues the assistant message token by token; for others it
sends a normal "continue" message.

## Files

- `src/rpc.ts`: shared RPC contract and `RESUME_MARKER` (must match exactly in server and GUI).
- `src/index.ts`: server part. Tracks resumable sessions, RPC `resume`/`list`,
  `context` hook that drops the marker from the outgoing request only.
- `src/gui.tsx`: GUI part (pill, commands, send-button patch). Builds to `dist/gui-experimental.cjs`.

## Build

```sh
npm install
npm run build   # vite -> dist/
npx tsc         # typecheck
```

Shipped as the public npm package `@machineonamission/opencode-resume`
(same name as the repo folder; GitHub: machineonamission/opencode-resume-plugin).
Installed through the `plugins` list in ~/Projects/NIXOS
`modules/llm/opencode/settings.nix` (opencode.json is generated, don't edit it).
Loader note: plugin entries must be an npm target or an absolute path — git URLs
do not work. To publish: `npm login` + `npm publish` (needs the
`@machineonamission` npm org; bump version first). Dev-on-desktop only: put the
absolute project path in the plugins list instead of the package name.

## Must-know

- GUI RPC must go through `session.server.client` (the session's OWN server), never `ctx.client`
  (the desktop sidecar): remote-connected windows would otherwise query the wrong server and the
  plugin would appear dead. The plugin's server part must be installed on the server running the
  session (for the md3 service that's the plugins list in NixOS settings.nix).
- Resume works without a flushed partial too: then the marker stays a plain user "continue"
  message (the token-strip path only arms when the tail carries assistant text).
- RPC handlers must be `async`. Call RPC methods with an explicit `{}` input.
- After an interrupt the history tail is an `idle` marker message, not the
  assistant turn: scan backwards past it.
- The `context` hook changes only the outgoing request, never stored history.

Debugging notes and the manual test checklist are in CLAUDE.md.
