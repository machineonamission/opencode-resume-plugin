import { Rpc } from "@opencode/plugin/rpc"

/**
 * The marker sentence admitted as a synthetic message when resuming.
 *
 * - For generic OpenAI-compatible providers (llama.cpp et al.), the server part strips this exact
 *   message from the outgoing request in the `context` hook, so the request ends with the partial
 *   assistant message and llama.cpp continues at the token level.
 * - For every other provider it remains a user message that instructs the model to continue — the
 *   standard recovery shape.
 *
 * It must stay exact: the hook matches it verbatim. Keep it a natural sentence so that a stray
 * occurrence typed by a user is extremely unlikely, yet so the model reads it as a continuation
 * instruction when it survives to the request.
 */
export const RESUME_MARKER =
  "Resume the interrupted response exactly from where it stopped, without repeating anything already written."

/** The session id under which the server tracks interruption state (opaque to the GUI). */
export const ResumeRPC = Rpc.define({
  id: "opencode-resume",
  methods: {
    /** Resume the interrupted turn of a session. Idempotent: a no-op result if not resumable. */
    resume: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    /** Full resumable snapshot, for a window that just loaded (RPC events are live-only). */
    list: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          resumable: {
            type: "array",
            items: {
              type: "object",
              properties: {
                sessionID: { type: "string" },
                reason: { type: "string" },
              },
              required: ["sessionID", "reason"],
              additionalProperties: false,
            },
          },
        },
        required: ["resumable"],
        additionalProperties: false,
      },
    },
  },
  events: {
    /** Emitted whenever a session becomes resumable or stops being resumable. */
    changed: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          resumable: { type: "boolean" },
          /** "user" | "failed" | "inactivity" | "superseded" | "shutdown" — empty when clearing. */
          reason: { type: "string" },
        },
        required: ["sessionID", "resumable"],
        additionalProperties: false,
      },
    },
  },
})
