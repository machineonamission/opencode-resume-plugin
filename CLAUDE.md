# opencode-resume

OpenCode (v2.3.0) desktop plugin: when a turn is interrupted (manual stop, provider error, any
non-success end), the empty composer's greyed-out send button becomes a **resume** button; clicking it
continues the assistant turn. For generic OpenAI-compatible providers (llama.cpp / llama-server and
anything else resolving to the `openai-compatible` provider package) it does true token-level
continuation; for every other provider it falls back to the standard synthetic-user "continue"
message.

## How it works

- **Server part (`src/index.ts`)** owns all state (survives window reloads):
  - Subscribes to `session.execution.started/succeeded/failed/interrupted` + `session.deleted` +
    `provider.updated`. Any non-success end marks the session resumable (reason `user` / `failed` /
    `inactivity` / `shutdown`); `superseded` interrupts are NOT resumable (a new prompt took over).
  - Exposes RPC `opencode-resume` (`src/rpc.ts`): `resume({sessionID})`, `list()`, event `changed`
    (live-only → GUI resyncs via `list()` on load/reconnect/session switch).
  - `resume()` guards that the stored history tail is an assistant message with non-empty text, then
    admits `RESUME_MARKER` (see `src/rpc.ts`) as a `delivery: "steer"` synthetic — this wakes the
    idle session (synthetic admit → execution.wake) and creates a new assistant step.
  - `session.hook("context")`: if a token-resume is pending and the request's provider package
    matches the openai-compatible hints, the trailing marker user-message is **popped from the
    outgoing request only** (history keeps it) → request ends on the assistant partial →
    llama.cpp/llama-server continues decoding at the token level. For other providers the marker
    stays as a user message that instructs the model to continue (the standard shape).
- **GUI part (`src/gui.tsx`, built to `dist/gui-experimental.cjs` via the `gui()` vite preset)**:
  - `ComposerPill` "Resume" (warning tone) above the composer while resumable.
  - DOM-patches `button[data-action="composer-submit"]` (stable host attr) when resumable && the
    composer is empty: swaps the inner `<svg>` for a play/continue triangle, sets
    `data-resume="1"`, `aria-label="Resume"`, enables the button, amber color via injected
    `Style` CSS. A document **capture-phase** click listener intercepts the click
    (`stopImmediatePropagation`) and calls the RPC `resume`. `MutationObserver` re-applies after
    Solid re-renders; state is restored when the composer is non-empty / not resumable.
  - Hidden `bind: "enter"` command: on an empty, focused composer of a resumable session, Enter
    resumes instead of doing nothing. `/resume` slash + palette commands; "Dismiss resume" command.
  - Resumable state = server truth (RPC event `changed` + `list()` resync); optimistic clear on click.

## Files

- `src/rpc.ts` — shared RPC contract + `RESUME_MARKER` (exact-match invariant with server hook).
- `src/index.ts` — server part (events, RPC, context hook).
- `src/gui.tsx` — GUI part (pill, commands, send-button patch).
- `vite.config.ts` — `gui()` preset writes `dist/gui-experimental.cjs`.

## Build / install / dev

```sh
npm install            # esbuild postinstall must be approved: npm install-scripts approve esbuild
npm run build          # vite build → dist/gui-experimental.cjs
npx tsc                # typecheck
```

Shipped as public npm package `@machineonamission/opencode-resume` (public GitHub:
`machineonamission/opencode-resume-plugin`). Production entry lives in the `plugins` list of
`~/Projects/NIXOS/modules/llm/opencode/settings.nix` — `~/.config/opencode/opencode.json` is
generated, never edit it. For dev iteration on the desktop, temporarily use the absolute path
`/home/melody/Projects/opencode-resume-plugin` as the plugin entry instead of the package name
(absolute paths are the other loader-accepted form); `vite build --watch` + GUI plugin
hot-reload then works. Restart OpenCode Desktop after server-part changes.

Publishing: `npm login` (needs the `@machineonamission` npm org created on npmjs.com), bump
`version`, `npm publish` (`--access public`). The unscoped `opencode-resume` name is TAKEN on
npm by an unrelated package — never use it.

## Debugging notes (2026-11-28 session, all verified)

- **RPC input wrapping**: the HTTP route `/api/rpc/:rpcID/:method` expects `{"input": <method input>}`
  (protocol `RpcInput = Schema.Struct({input: optional(Unknown)})`); the server validates
  `method.input` against the *unwrapped* value. `client.rpc(def).list()` with no argument serializes
  `input: undefined` → server 400 `rpc.invalid_input "Expected object"`. That was why every desktop
  `list` call 400'd. **Always call with an explicit `{}`** (`list({})`).
- **RPC handlers MUST be async** — the dispatcher does `handler(i).then(...)`; a sync handler
  crashes with `rpc.internal` (`t(i).then is not a function`). `list()` is `async` for this reason.
- **Stored history tail after an interrupt is an `idle` marker message**
  (`{type:"idle", outcome}`), not the assistant turn — the resume guard scans backwards past
  trailing `idle`/`system` messages.
- **Partial text flush timing**: streamed deltas are batched (~100 ms, `publish-llm-event.ts`
  `deltaBatchInterval`) and the stored assistant `content` blocks materialize in chunks; a
  `publisher.flush()` runs even on abort (`Effect.ensuring` in `runner/step.ts`) before
  `failAssistant(STEP_INTERRUPTED)`. So real mid-answer stops DO persist a partial text block;
  stops before the first flush leave `content: []` (guard then correctly says `no-partial-output`).
- **Guard only counts `text` blocks** (not `reasoning`): token continuation needs the assistant
  tail to carry the partial answer.
- Test-server learnings (`opencode serve` on a llama-swap box): llama-swap model swaps make
  first-token latency wildly variable (28 s+ cold, or total stalls) — use a small always-warm
  iGPU/CPU model for tests, and expect `provider.invalid-output "stream ended without finish"`
  when a swap evicts mid-request. `opencode serve` protects its HTTP API with basic auth
  (`opencode:<password>` from "server password" line in stdout); the GUI plugin path needs the
  desktop. Code Mode `fetch` got harness "permission.rejected: shell" responses on POSTs to local
  ports at times — `node -e` with `fetch` + `Authorization` header (capital A) works.
- Desktop config: `~/.config/opencode/opencode.json` is GENERATED by NixOS
  (`~/Projects/NIXOS/modules/llm/opencode`) — the plugin entry lives there; do not edit the
  generated file, and note the GUI-plugin key in generated config is `plugins` (test dir used `plugin`).
- **Plugin loader** (`packages/core/src/plugin/module.ts`): target must be an **absolute path** or an
  **npm target** — git URLs are NOT supported (a `https://…` string gets resolved as a relative path
  and silently never loads). Scoped npm names pass through intact (version strip only applies at
  `lastIndexOf("@") > 0`).
- Git push from this machine: `credential.https://github.com.helper` in `~/.gitconfig` points at
  nonexistent `credential-gh` and breaks `git push`; per-command workaround that works:
  `git -c credential.helper= push "https://x-access-token:$(gh auth token)@github.com/<owner>/<repo>.git" main`
  (token goes straight from the keyring, never written to disk or stored).

## Gotchas / verified facts (v2.3.0)

- The v2 repo checkout is stale (2.0.26); API surface was verified against npm
  `@opencode/plugin@2.3.0` / `@opencode/client@2.3.0` d.ts (probe copy at
  `/tmp/opencode-resume-probe/node_modules`) and by string-grepping the installed desktop app.asar.
- `@opencode/client`'s `client.rpc()` typing wants a "portable" definition; the
  `@opencode/plugin/rpc` one is structurally identical at runtime → cast through `as never` at the
  boundary (see `resumeRpc()` in `src/gui.tsx`).
- 2.3.0 GUI plugin declarations have no custom-`icons` field → the resume triangle is injected
  straight into the host button's `<svg>`, and the pill uses the built-in `refresh` icon.
- Disabled buttons swallow clicks → the patch must `button.disabled = false` and rely on the
  capture-phase document listener.
- `session.synthetic` admits an inbox item AND wakes execution (resume defaults truthy) — that's what
  makes idle-session resume work.
- Partial assistant text IS persisted and replayed; each new step gets a fresh assistant message
  (the resumed continuation renders as a second bubble — accepted).
- The `context` hook mutates only the outgoing request, never stored history.

## Test checklist (manual, in OpenCode Desktop)

1. Start a long answer on a llama.cpp (openai-compatible) session, hit stop mid-stream → pill
   appears, empty composer shows amber triangle.
2. Click it → new assistant bubble continues from the partial tail (verify token-wise continuation
   on the llama-server side, e.g. no repeated text).
3. Same on an Anthropic/OpenAI session → marker survives into request (check logs), model continues
   as a normal "continue" turn.
4. Interrupt right after a tool call → resume still works (marker kept even for compatible
   providers is fine; strip only affects the request shape).
5. Provider error (stop llama-server mid-stream) → same affordance via `execution.failed`.
6. Type into composer → button restores to normal send; empty + Enter still resumes.
7. Restart the desktop app mid-interrupted-state → pill/affordance reappears (list() resync).

## Portability findings (2026-11-30, verified against @opencode/plugin 2.3.0 typings + GUI docs)

- GUI SDK `ctx.client` is **the desktop app's own sidecar server**, always. Windows connected to a
  remote server (HTTP/SSH/WSL) still run the GUI bundle (main process ships the sidecar's bundles
  to every window), but a plugin using ctx.client would query the sidecar, not the session's server
  → the resume UI looked dead on the md3 service. Fix: use `session.server.client` (ServerRef.client,
  "the server's API client") for list/resume/events, per current session. 0.1.1 does this.
- The GUI bundle on a remote-connected desktop comes from that desktop's LOCAL config install, but
  the interrupt tracking + context hook must be on the server running the session — for
  opencode.melhome.me that's the md3 service (NixOS plugins list). One entry per machine is
  unavoidable (desktop loads bundles only from its own server).
- Web UI (opencode.melhome.me in a browser): GUI plugins do NOT load there — third-party GUIs are
  desktop-app-only (sidecar-served); the web platform bits in the SDK (`platform:"web"`,
  localStorage stores) exist but the web app loads no third-party GUI bundles in 2.3.0. A server
  cannot push GUI code to clients. Not fixable from plugin side.
- Free/hosted providers: an abort can leave no flushed assistant text → old guard returned
  `no-partial-output` and the UI silently vanished. Now resume ALWAYS admits the marker; token
  strip only arms when a partial exists, otherwise the marker rides as a user continue message
  (reason `continue-message` in the resume result / `[resume] guard tail` log line).
