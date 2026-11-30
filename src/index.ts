import { Plugin } from "@opencode/plugin"
import { ResumeRPC, RESUME_MARKER } from "./rpc.js"

// The generic OpenAI-compatible provider's package id (llama.cpp and other /v1/chat/completions
// servers resolve to it). A provider whose package matches any of these substrings is treated as
// able to continue from a trailing assistant message (token-level continuation on llama.cpp).
const OPENAI_COMPATIBLE_HINTS = [
  "openai-compatible",
  "openai_compat",
  "llama",
  "llama-cpp",
  "llama.cpp",
  "llama-server",
]

function isCompatiblePackage(pkg: string | undefined): boolean {
  if (!pkg) return false
  const lower = pkg.toLowerCase()
  return OPENAI_COMPATIBLE_HINTS.some((h) => lower.includes(h))
}

// Concatenate the text parts of a stored assistant message, to detect a partial output.
// Only visible `text` blocks count: token-level continuation needs the assistant tail to carry
// the partial answer. (Reasoning-only aborts legitimately have nothing to continue into.)
function assistantText(message: any): string {
  if (message?.type !== "assistant") return ""
  const content = message?.content
  if (!Array.isArray(content)) return ""
  let out = ""
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string") out += part.text
  }
  return out
}

function textOfRequestMessage(message: any): string {
  if (message?.role !== "user") return ""
  const content = message?.content
  if (!Array.isArray(content)) return ""
  let out = ""
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string") out += part.text
  }
  return out
}

export default Plugin.define({
  id: "opencode-resume",
  async setup(ctx) {
    console.log("[resume] setup start")
    // Per-session interruption reason recorded since the last non-interrupted outcome.
    const interrupted = new Map<string, string>()
    // Per-session providerIDs we detected as token-continuation-capable (from session context reads).
    const compatibleCache = new Map<string, boolean>()
    // Sessions whose next primary model call should attempt token-level continuation.
    const pendingTokenResume = new Set<string>()

    // --- Provider capability detection -------------------------------------

    const refreshCompatibility = async () => {
      try {
        const providers = (await ctx.provider.list({})) as any
        for (const p of providers?.data ?? []) {
          if (isCompatiblePackage(p?.package)) compatibleCache.set(p.id, true)
        }
      } catch {
        // Best effort.
      }
    }
    await refreshCompatibility()
    console.log("[resume] compatibility refreshed", [...compatibleCache.keys()])

    // --- Resumable bookkeeping + RPC eventing ------------------------------

    const emit = (sessionID: string, resumable: boolean, reason?: string) => {
      try {
        void rpcHandle?.events.emit("changed", {
          sessionID,
          resumable,
          ...(reason ? { reason } : {}),
        } as any)
      } catch {
        // Ignore: emit is best-effort; the list() method is authoritative on load.
      }
    }

    const markResumable = (sessionID: string, reason: string) => {
      interrupted.set(sessionID, reason)
      emit(sessionID, true, reason)
    }

    const clearResumable = (sessionID: string) => {
      if (interrupted.delete(sessionID)) emit(sessionID, false)
    }

    // --- RPC contract ------------------------------------------------------

    let rpcHandle: any = null
    try {
      rpcHandle = await ctx.rpc.register(ResumeRPC as never, {
      async resume(input: any) {
        const sessionID = input?.sessionID as string
        if (!sessionID) return { ok: false, reason: "invalid" }
        if (!interrupted.has(sessionID)) return { ok: false, reason: "not-interrupted" }

        // Read the history tail to decide the resume SHAPE: a partial assistant turn enables
        // token-level continuation on OpenAI-compatible providers. Without a partial (abort
        // before the first text flush, hosted providers that discard unflushed output), the
        // marker survives as a plain user "continue" message — still a real resume.
        let messages: any[] = []
        try {
          const ctxResult: any = await ctx.session.context({ sessionID })
          messages = Array.isArray(ctxResult) ? ctxResult : (ctxResult?.data ?? [])
        } catch {
          return { ok: false, reason: "read-failed" }
        }
        // The stored tail after an interrupt is an `idle` marker message, not the assistant turn;
        // scan backwards past non-content markers (idle/system) to find the last substantive turn.
        let last: any = null
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i]
          if (m?.type === "idle" || m?.type === "system") continue
          last = m
          break
        }
        console.log("[resume] guard tail", JSON.stringify({ n: messages.length, type: last?.type }).slice(0, 200))
        const hasPartial = last && last.type === "assistant" && assistantText(last).trim().length > 0
        if (hasPartial) {
          // Only attempt token-level continuation when there is actually a partial to continue into.
          pendingTokenResume.add(sessionID)
        }
        interrupted.delete(sessionID) // execution.started will follow; don't double-count

        try {
          await ctx.session.synthetic({
            sessionID,
            text: RESUME_MARKER,
            delivery: "steer",
            // resume:true wakes the idle session so the drained marker runs.
            // (session.synthetic admits an inbox item and wakes execution.)
          } as any)
        } catch (err: any) {
          pendingTokenResume.delete(sessionID)
          return { ok: false, reason: "admit-failed" }
        }

        return { ok: true, reason: hasPartial ? "token-continuation" : "continue-message" }
      },

      async list() {
        const resumable: Array<{ sessionID: string; reason: string }> = []
        for (const [sessionID, reason] of interrupted) resumable.push({ sessionID, reason })
        return { resumable }
      },
      } as any)
      console.log("[resume] rpc registered")
    } catch (err) {
      console.log("[resume] rpc register FAILED", err)
    }

    // --- Event subscription ------------------------------------------------

    // The server part owns all interrupt detection: it is provider-agnostic and survives window
    // reloads, so the GUI simply renders what the server knows.
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.deleted",
            "provider.updated",
          ] as any,
          signal: controller.signal,
        })) {
          if (controller.signal.aborted) break
          const ev = event as any
          const type = ev.type
          const sessionID: string | undefined = ev.data?.sessionID
          if (type === "provider.updated") {
            void refreshCompatibility()
            continue
          }
          if (!sessionID) continue
          if (type === "session.execution.started") {
            clearResumable(sessionID)
          } else if (type === "session.execution.succeeded") {
            clearResumable(sessionID)
          } else if (type === "session.execution.failed") {
            // Only surfaces the resume affordance for non-retryable failures (the turn has ended).
            markResumable(sessionID, "failed")
          } else if (type === "session.execution.interrupted") {
            const reason = ev.data?.reason
            if (reason === "superseded") {
              // A new prompt already took over the turn; do not offer resume.
              clearResumable(sessionID)
            } else {
              markResumable(sessionID, reason ?? "interrupted")
            }
          } else if (type === "session.deleted") {
            clearResumable(sessionID)
            compatibleCache.delete(sessionID)
            pendingTokenResume.delete(sessionID)
          }
        }
      } catch {
        // The stream closed (plugin unload); nothing to do.
      }
    })()

    // --- Context hook: token-level continuation for compatible providers ----

    await ctx.session.hook("context", (event: any) => {
      const sessionID: string | undefined = event?.sessionID
      if (!sessionID) return
      const providerID: string | undefined = event?.model?.providerID
      const compatible = providerID ? compatibleCache.get(providerID) : undefined
      // Strip the synthetic marker only on a pending token-resume for an OpenAI-compatible
      // provider, so the outgoing request ends with the assistant partial.
      const isTokenResume =
        pendingTokenResume.has(sessionID) &&
        (compatible === true || (providerID ? OPENAI_COMPATIBLE_HINTS.some((h) => String(providerID).toLowerCase().includes(h)) : false))

      // The token-resume flag is consumed on the first primary call of this resume cycle.
      if (pendingTokenResume.has(sessionID)) {
        console.log("[resume] context hook pending; provider", providerID, "cached", compatible, "tokenResume", isTokenResume)
        if (!isTokenResume) pendingTokenResume.delete(sessionID)
      }
      if (!isTokenResume) return

      const messages = event.messages
      if (!Array.isArray(messages) || messages.length === 0) return
      const last = messages[messages.length - 1]
      const text = textOfRequestMessage(last)
      if (text && text.trim() === RESUME_MARKER.trim()) {
        // Drop the trailing synthetic user message so the request ends on the assistant tail.
        messages.pop()
        console.log("[resume] STRIPPED marker from outgoing request (token continuation)")
      } else {
        console.log("[resume] hook fired, last msg not marker:", JSON.stringify(text).slice(0, 80))
      }
    })
  },
})
