/// <reference types="vite/client" />
import { Plugin, Command, ComposerPill, Style } from "@opencode/plugin/gui"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { ResumeRPC } from "./rpc"

type ResumeChanged = { sessionID: string; resumable: boolean }

const RESUME_ICON_PATHS =
  '<path d="M4.5 3.2a.7.7 0 0 1 1.06-.6l7.2 4.8a.7.7 0 0 1 0 1.2l-7.2 4.8a.7.7 0 0 1-1.06-.6V3.2z" fill="currentColor" stroke="none"/>'
const RESUME_STYLE = `
button[data-action="composer-submit"][data-resume="1"] {
  color: var(--color-warning, #f59e0b) !important;
}
`

export default Plugin.define({
  setup(ctx) {
    const [state, setState] = createSignal<Record<string, ResumeChanged>>({})

    function isResumable(sessionID: string) {
      return state()[sessionID]?.resumable === true
    }
    function mark(sessionID: string, resumable: boolean) {
      const current = state()
      if (current[sessionID]?.resumable === resumable) return
      setState({ ...current, [sessionID]: { sessionID, resumable } })
    }

    function activeSessionID() {
      return ctx.sessions.current()?.id
    }

    // The GUI must talk to the server that OWNS the session, not the desktop app's own sidecar:
    // sessions on remote servers (SSH/HTTP) live there, and the plugin's server part — which
    // tracks the interrupts and runs the resume — is installed on that server. `session.server.client`
    // is exactly that client; ctx.client is only the fallback (e.g. the sidecar's own sessions).
    type ResumeRpcClient = {
      resume: (input: { sessionID: string }) => Promise<unknown>
      list: (input: Record<string, never>) => Promise<unknown>
      events: { on: (name: "changed", handler: (event: { data: unknown }) => void) => () => void }
    }
    function resumeRpc(client: unknown) {
      return (client as any).rpc(ResumeRPC as never) as unknown as ResumeRpcClient
    }

    function clientForSession(sessionID: string) {
      const session = ctx.sessions.list().find((s) => s.id === sessionID)
      return session?.server?.client ?? ctx.client
    }

    async function doResume(sessionID: string) {
      console.log("[resume-gui] doResume", sessionID)
      mark(sessionID, false)
      try {
        const out = await resumeRpc(clientForSession(sessionID)).resume({ sessionID })
        console.log("[resume-gui] resume result", JSON.stringify(out))
      } catch (err) {
        console.log("[resume-gui] resume FAILED", err)
        // Server events / list() resync will correct state.
      }
      void sync(clientForSession(sessionID))
    }

    async function sync(client: unknown) {
      try {
        // NOTE: the argument must be passed explicitly — the client serialises a missing
        // argument as an absent `input` key, and the server rejects undefined input.
        const response = (await resumeRpc(client).list({})) as {
          resumable?: Array<{ sessionID: string; reason?: string }>
        }
        const next: Record<string, ResumeChanged> = {}
        for (const entry of response.resumable ?? []) next[entry.sessionID] = { sessionID: entry.sessionID, resumable: true }
        setState(next)
      } catch (err) {
        console.log("[resume-gui] list() failed", err)
        // Server not reachable yet (or does not run the plugin); will resync on next trigger.
      }
    }

    // ---- resumable state: track the CURRENT session's server, resubscribe on switch/restart
    createEffect(() => {
      const session = ctx.sessions.current()
      const client = session?.server?.client
      if (!client) return
      const rpc = resumeRpc(client)
      const unsubscribe = rpc.events.on("changed", (event) => {
        const data = event.data as ResumeChanged
        if (data && typeof data.sessionID === "string") mark(data.sessionID, data.resumable === true)
      })
      onCleanup(() => {
        try {
          unsubscribe()
        } catch {}
      })
      void sync(client)
    })

    // ---- the send button becomes a resume button when the composer is empty
    const SUBMIT_SELECTOR = "button[data-action=\"composer-submit\"]"
    const [active, setActive] = createSignal(false)

    type Original = { paths: string; viewBox: string | null; ariaLabel: string | null; disabled: boolean }
    const originals = new WeakMap<HTMLButtonElement, Original>()

    function patchButton(button: HTMLButtonElement) {
      const svg = button.querySelector("svg")
      if (!svg) return
      const sessionID = activeSessionID()
      if (!sessionID) return
      if (button.getAttribute("data-resume") === "1" && button.getAttribute("data-resume-session") === sessionID) return
      console.log("[resume-gui] patching send button for", sessionID)

      if (!originals.has(button)) {
        originals.set(button, {
          paths: svg.innerHTML,
          viewBox: svg.getAttribute("viewBox"),
          ariaLabel: button.getAttribute("aria-label"),
          disabled: button.disabled,
        })
      }
      if (button.getAttribute("data-resume") !== "1") button.setAttribute("data-resume", "1")
      button.setAttribute("data-resume-session", sessionID)
      button.setAttribute("aria-label", "Resume")
      button.setAttribute("title", "Resume the interrupted turn from where it stopped")
      button.disabled = false
      button.tabIndex = 0
      if (svg.getAttribute("viewBox") !== "0 0 16 16") svg.setAttribute("viewBox", "0 0 16 16")
      if (svg.innerHTML !== RESUME_ICON_PATHS) svg.innerHTML = RESUME_ICON_PATHS
    }

    function unpatchButton(button: HTMLButtonElement) {
      if (button.getAttribute("data-resume") !== "1") return
      const original = originals.get(button)
      button.removeAttribute("data-resume")
      button.removeAttribute("data-resume-session")
      if (!original) return
      const svg = button.querySelector("svg")
      if (svg) {
        if (svg.innerHTML !== original.paths) svg.innerHTML = original.paths
        if (svg.getAttribute("viewBox") !== original.viewBox) {
          if (original.viewBox) svg.setAttribute("viewBox", original.viewBox)
          else svg.removeAttribute("viewBox")
        }
      }
      if (button.getAttribute("aria-label") !== original.ariaLabel) {
        if (original.ariaLabel) button.setAttribute("aria-label", original.ariaLabel)
        else button.removeAttribute("aria-label")
      }
      if (button.disabled !== original.disabled) button.disabled = original.disabled
    }

    function applyDOM() {
      for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>(SUBMIT_SELECTOR))) {
        if (active()) patchButton(button)
        else unpatchButton(button)
      }
    }

    createEffect(() => {
      const resumable = (() => {
        const sessionID = activeSessionID()
        return !!sessionID && isResumable(sessionID)
      })()
      let empty = false
      const composer = ctx.screen.current()?.composer
      if (composer) empty = composer.text().trim() === ""
      const next = resumable && empty
      if (next !== active()) setActive(next)
      queueMicrotask(applyDOM)
    })

    // Re-apply after Solid re-renders the composer button (idempotent).
    let scheduled = false
    const observer = new MutationObserver(() => {
      if (scheduled) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        applyDOM()
      })
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["disabled", "aria-label", "class", "data-resume"],
    })
    onCleanup(() => observer.disconnect())

    // Capture-phase click interception: disabled buttons swallow clicks, but we
    // enable while patched, so this must run before the host's own handler.
    const onClick = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest?.(SUBMIT_SELECTOR) as HTMLButtonElement | null
      if (!button || button.getAttribute("data-resume") !== "1") return
      console.log("[resume-gui] intercepted resume click")
      event.preventDefault()
      event.stopImmediatePropagation()
      const sessionID = button.getAttribute("data-resume-session")
      if (sessionID) void doResume(sessionID)
    }
    document.addEventListener("click", onClick, true)
    onCleanup(() => document.removeEventListener("click", onClick, true))

    ctx.add(Style, RESUME_STYLE)

    // ---- resume affordances: pill above the composer + commands
    ctx.add(ComposerPill, {
      id: "resume",
      order: 1,
      show: (input) => {
        if (!isResumable(input.session.id)) return undefined
        return {
          label: "Resume",
          icon: "refresh",
          tone: "warning",
          title: "Resume the interrupted turn from where it stopped",
          run: () => void doResume(input.session.id),
        }
      },
    })

    ctx.add(Command, {
      id: "resume",
      title: "Resume interrupted turn",
      description: "Continue the interrupted assistant turn from where it stopped",
      keywords: "continue interrupt resume",
      section: "session",
      slash: { name: "resume" },
      run: () => {
        const sessionID = activeSessionID()
        if (sessionID) void doResume(sessionID)
      },
    })

    // Empty Enter on an interrupted session resumes instead of doing nothing.
    ctx.add(Command, {
      id: "resume-enter",
      title: "Resume interrupted turn (Enter)",
      bind: "enter",
      hidden: true,
      editable: true,
      run: () => {
        const session = ctx.sessions.current()
        const composer = ctx.screen.current()?.composer
        if (!session || !composer) return false
        if (!composer.focused()) return false
        if (composer.text().trim() !== "") return false
        if (!isResumable(session.id)) return false
        void doResume(session.id)
      },
    })

    ctx.add(Command, {
      id: "resume-clear",
      title: "Dismiss resume",
      description: "Stop offering to resume the interrupted turn in this session",
      keywords: "continue interrupt dismiss",
      section: "session",
      run: () => {
        const sessionID = activeSessionID()
        if (sessionID) mark(sessionID, false)
      },
    })
  },
})
