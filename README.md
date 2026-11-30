# @machineonamission/opencode-resume

OpenCode desktop plugin: after an interrupted turn (manual stop, provider error,
inactivity), the empty composer's send button becomes a **Resume** button — one
click continues the assistant's turn.

- **OpenAI-compatible providers** (llama.cpp / llama-server via llama-swap, etc.):
  true token-level continuation. The interrupted partial response is kept in the
  request and the marker message is stripped from the outgoing request only, so
  the model continues exactly where it stopped.
- **Every other provider**: the marker survives as a user message — a normal
  "continue from where you left off" turn.

## Install (OpenCode desktop)

Add to the `plugins` list in your OpenCode config:

```json
{ "plugins": ["@machineonamission/opencode-resume"] }
```

(or as `{ package = "@machineonamission/opencode-resume"; }` in NixOS-managed
config). Restart OpenCode Desktop.

## Usage

- Stop a turn mid-answer → an amber **resume triangle** replaces the send
  button, plus a "Resume" pill above the composer.
- Click it, press Enter on the empty composer, or run `/resume`.
- "Dismiss resume" (command palette) hides it without resuming.

Requires OpenCode ≥ 2.3.0 (desktop; the GUI part is an Electron plugin).

## Notes

- Continuation appears as a new assistant bubble (host behavior: each step is a
  new assistant message).
- `RESUME_MARKER` in `src/rpc.ts` must stay byte-exact — the server's `context`
  hook matches it verbatim to strip it from the request.
- See [CLAUDE.md](./CLAUDE.md) for architecture and debugging notes.
