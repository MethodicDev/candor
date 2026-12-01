"use client"

import * as React from "react"
import { ArrowUp, LoaderCircle, Paperclip, Square, TriangleAlert } from "lucide-react"
import { cn } from "@/lib/utils"
import type { Attachment, ComposerScope, EntityRef, MentionOption, SlashCommand } from "@/registry/foundation/chat"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/registry/ui/tooltip"
import { Locked } from "@/registry/ui/locked"
import { EntityChip, useEntityKinds } from "@/registry/chat/entity-chip"
import { AttachmentChip } from "@/registry/chat/attachment-preview"
import { neutralizeBidi } from "@/registry/foundation/bidi"
import { useFormat, place, useStrings } from "@/registry/foundation/locale"
import { motion, useArrived, useLeaving } from "@/registry/foundation/motion"
import { isComposingKey } from "@/registry/foundation/use-shortcut"

/** Gives `node` to one ref and returns what takes it back: a callback's own cleanup (React 19), or it called with `null`, or the object emptied. */
function giveRef<T>(ref: React.Ref<T> | undefined, node: T | null): () => void {
  if (typeof ref === "function") {
    const cleanup = ref(node)
    return typeof cleanup === "function" ? cleanup : () => ref(null)
  }
  if (!ref) return () => {}
  ;(ref as React.RefObject<T | null>).current = node
  return () => {
    ;(ref as React.RefObject<T | null>).current = null
  }
}

/**
 * One callback ref that gives the element to the app's ref and to the item's own, the same function while neither
 * changes, so React gives the element again only when one does: a ref the app passes after the first render takes over.
 * Each may be an object, a callback (with or without React 19's cleanup) or `undefined`.
 */
function useMergedRef<T>(own: React.Ref<T> | undefined, app: React.Ref<T> | undefined): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      const releases = [giveRef(own, node), giveRef(app, node)]
      return () => releases.forEach((release) => release())
    },
    [own, app]
  )
}

/**
 * @motion pop:chip A mention or attachment chip pops in when the person adds one while writing, and a chip they
 * remove pops out. Chips that were there when the composer first drew, such as a restored draft, appear still.
 */
const chipMotion = motion("composer", "chip", "pop")
/**
 * @motion overlay:menu The mention and command menu rises a little and fades in above the field when the person types
 * the character that opens it, and goes at once when it closes. Under reduced motion it is a short fade.
 */
const menuMotion = motion("composer", "menu", "overlay", { variant: "slide" })
/**
 * @motion press:send Send and Stop shrink a little while they are held down and return when let go. A Send that is
 * locked never moves, and under reduced motion neither changes size.
 */
const sendMotion = motion("composer", "send", "press", { amp: "0.9" })
/**
 * @motion live:sending While the app reports that the message is being sent, a spinner turns in place of Send's
 * arrow. It stops when the app says sending is over, and under reduced motion the spinner is still.
 */
const sendingMotion = motion("composer", "sending", "live", { dur: 1000 })

/** Composer's fixed words; override them under `composer` in LocaleProvider's `strings`. */
export const composerStrings = {
  placeholder: "Ask a question, or describe a change",
  label: "Message",
  commands: "Commands",
  mentions: "Mentions",
  attachFiles: "Attach files",
  production: "Production",
  nonProduction: "Non-production",
  offline: "You’re offline. Your message will wait here.",
  /** Why Send and Attach files can't be pressed while the box is locked or offline; the box says the reason itself. */
  lockedUnavailable: "Not available right now",
  /** Why Send can't be pressed while sending is held; the box says what it waits for. */
  lockedHeld: "Sending waits",
  /** Why Send can't be pressed with nothing written. */
  lockedEmpty: "Write a message first",
  /** Why Send can't be pressed while the message is on its way. */
  lockedSending: "Sending your message",
  /** Why Send can't be pressed while the reply is still arriving and the app gave no way to stop it. */
  lockedStreaming: "The reply is still arriving",
  hintSend: "send",
  hintNewLine: "new line",
  hintMention: "mention",
  hintCommand: "command",
  /** In the keyboard hint: the key, then what it does; `{keys}` is the key and `{action}` its hint. */
  hintItem: "{keys} {action}",
  stop: "Stop",
  send: "Send",
  dropFiles: "Drop files to attach",
  /** The name of the row of mentioned records and attached files above the text box. */
  tray: "Attached to this message",
}

export type ComposerState =
  | "ready"
  | "sending"
  | "streaming"
  | { kind: "locked"; reason: string }
  | { kind: "offline"; reason?: string | undefined }
  /** Typing stays open, but sending waits, and the box says why: "Your partner is still thinking". */
  | { kind: "held"; reason: string }

type Trigger = { char: "@" | "/"; start: number; query: string }

type MenuItem =
  | { type: "mention"; option: MentionOption }
  | { type: "command"; command: SlashCommand }

/** The @ or / token the caret sits in, if any. A / only counts at the start of the message. */
function findTrigger(value: string, caret: number): Trigger | null {
  const before = value.slice(0, caret)
  const m = /(^|\s)([@/])([\w.-]*)$/.exec(before)
  if (!m) return null
  const char = m[2] as "@" | "/"
  const start = before.length - m[3]!.length - 1
  if (char === "/" && before.slice(0, start).trim() !== "") return null
  return { char, start, query: m[3]! }
}

const groupOf = (item: MenuItem, commandsLabel = "Commands") => (item.type === "command" ? commandsLabel : item.option.group)

/** Whether a drag carries files (not text or a link being dragged around the page). */
const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files")

const referenceKey = (r: EntityRef) => `${r.kind}:${r.name}`
const attachmentKey = (a: Attachment) => a.id

/** A removed chip, kept for the length of its pop-out and hidden from assistive tech. */
function LeavingChip({ onDone, children }: { onDone: () => void; children: React.ReactNode }) {
  return (
    <span aria-hidden data-leaving style={chipMotion} className="pointer-events-none inline-flex max-w-full cd-pop-out" onAnimationEnd={onDone}>
      {children}
    </span>
  )
}

/**
 * Where a person asks. Mentions (@) attach things in the user's system as chips the agent
 * receives as references, not as text it has to parse; slash commands (/) start
 * a known action. The scope pill says which environment the ask runs
 * against, and turns to a warning when that is production.
 *
 * Enter sends, Shift+Enter breaks a line. While an agent replies the send button
 * becomes Stop. A locked composer says why; an offline one says so. With
 * `onAttach`, files can also be pasted or dropped onto it. `tools` adds your
 * own controls to the toolbar, such as a dictation button. A held composer
 * (`{ kind: "held", reason }`) keeps typing open and says why sending waits.
 * `textareaRef` focuses the box from outside, e.g. after a new project starts.
 * An @ option can say its state, or that it can't be used now and why.
 * Mentioned records and attached files sit above the box in a group named
 * "Attached to this message"; removing one moves focus to the chip after it,
 * the one before when it was the last, or the box when none is left.
 *
 * `layout="inline"` draws one line that grows as the person writes, up to
 * `maxRows`, with Send at its inline end; `note` adds a quiet line under the
 * box, such as the app's cost hint.
 */
function Composer({
  value,
  onValueChange,
  onSubmit,
  onStop,
  state = "ready",
  scope,
  onScopeClick,
  mentions = [],
  commands = [],
  references = [],
  onReferencesChange,
  attachments = [],
  onAttach,
  accept,
  onRemoveAttachment,
  placeholder: placeholderProp,
  label: labelProp,
  tools,
  textareaRef,
  sendShape = "square",
  hints = true,
  layout = "stacked",
  maxRows = 6,
  sendLabel,
  note,
  className,
}: {
  /** The text in the box. */
  value: string
  /** Called with the new text as the person types. */
  onValueChange: (value: string) => void
  /** Called on send with the text and the entities mentioned. */
  onSubmit: (value: string, references: EntityRef[]) => void
  /** Shown as Stop while a reply is streaming. */
  onStop?: (() => void) | undefined
  /** ready, sending, streaming, locked (with a reason), held (typing open, sending waits, with a reason) or offline. */
  state?: ComposerState | undefined
  /** Where the next message's work lands; production turns the pill to a warning. */
  scope?: ComposerScope | undefined
  /** Makes the scope pill a button, e.g. to change environment. */
  onScopeClick?: (() => void) | undefined
  /**
   * What @ can insert, grouped under their headings. An option can carry a `status` ("Connected"), be `unavailable`
   * with the reason (shown, and it can't be chosen), or call `onChoose` in place of inserting, e.g. to sign in first.
   */
  mentions?: MentionOption[] | undefined
  /** What / can run, only at the start of a message. */
  commands?: SlashCommand[] | undefined
  /** Entities already attached, shown as chips. A chip added after the composer drew pops in; a removed one pops out. */
  references?: EntityRef[] | undefined
  /** Called when a chip is added or removed. */
  onReferencesChange?: ((references: EntityRef[]) => void) | undefined
  /** Files attached, with upload progress or an error, as chips that pop in when added and out when removed. */
  attachments?: Attachment[] | undefined
  /** Shows an attach button; called with the chosen files. */
  onAttach?: ((files: File[]) => void) | undefined
  /**
   * Which files the attach button's picker offers, as for `<input accept>` (e.g. "image/*,.pdf"). Files pasted or
   * dropped arrive as they are, so check types where you upload.
   */
  accept?: string | undefined
  /** Called when a file is removed. */
  onRemoveAttachment?: ((id: string) => void) | undefined
  /** Shown in the empty box; "Ask a question, or describe a change" by default. */
  placeholder?: string | undefined
  /** The accessible name of the text box; "Message" by default. */
  label?: string | undefined
  /** Your own controls in the toolbar, after the attach button: a dictation button, a model picker. */
  tools?: React.ReactNode | undefined
  /**
   * The keyboard hints shown at wide widths ("↵ send · ⇧↵ new line"), naming @ and / only when `mentions` or
   * `commands` are given. Defaults to true; false hides them.
   */
  hints?: boolean | undefined
  /** The text box, to focus it or read its selection from outside. */
  textareaRef?: React.Ref<HTMLTextAreaElement> | undefined
  /** The send button's shape: "square" (the default, rounded corners) or "round". */
  sendShape?: "square" | "round" | undefined
  /**
   * `stacked` (the default): the box over a toolbar of attach, `tools`, the scope pill, the keyboard hints and Send.
   * `inline`: one line that grows as the person writes, up to `maxRows`, with attach before it and `tools` and Send
   * after it. Inline has no keyboard hints, and the scope pill sits under the box. Enter sends and Shift+Enter breaks a
   * line in both.
   */
  layout?: "stacked" | "inline" | undefined
  /** With `layout="inline"`, how many lines the box grows to before it scrolls. Defaults to 6. */
  maxRows?: number | undefined
  /** The send button's accessible name, such as "Start"; "Send" by default. */
  sendLabel?: string | undefined
  /**
   * A quiet line under the box, in the app's words: a cost hint such as "About 8¢ a reply, estimated". Screen readers
   * read it with the box and Send. Say so when an amount is an estimate; the kit doesn't work it out.
   */
  note?: React.ReactNode | undefined
  /** Classes, merged with Candor's. */
  className?: string | undefined
}) {
  const kindOf = useEntityKinds()
  const t = useStrings("composer", composerStrings)
  // In the keyboard hint, between one key's entry and the next.
  const { separator } = useFormat()
  const placeholder = placeholderProp ?? t("placeholder")
  const label = labelProp ?? t("label")
  const id = React.useId()
  const textarea = React.useRef<HTMLTextAreaElement>(null)
  const setTextarea = useMergedRef<HTMLTextAreaElement>(textarea, textareaRef)
  // Files dragged over the composer: a count of enter/leave pairs, since child elements fire their own.
  const [dragDepth, setDragDepth] = React.useState(0)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const [trigger, setTrigger] = React.useState<Trigger | null>(null)
  // The highlighted option, for the trigger it was chosen under: a new trigger, or a changed query, starts at the top.
  const [picked, setPicked] = React.useState<{ for: string | null; index: number }>({ for: null, index: 0 })

  // Chips added after the composer first drew pop in; chips just removed pop out as inert ghosts, then go. Chips there
  // at first render are drawn still: nothing moves for a state the reader already had.
  const referenceArrived = useArrived(React.useMemo(() => references.map(referenceKey), [references]))
  const attachmentArrived = useArrived(React.useMemo(() => attachments.map(attachmentKey), [attachments]))
  const referenceMotion = useLeaving(references, referenceKey)
  const attachmentMotion = useLeaving(attachments, attachmentKey)

  const held = typeof state === "object" && state.kind === "held" ? state : null
  const locked = typeof state === "object" && state.kind !== "held" ? state : null
  const canAttach = Boolean(onAttach) && !locked
  const busy = state === "sending" || state === "streaming"
  const hasContent = value.trim().length > 0 || references.length > 0
  const canSend = !locked && !held && !busy && hasContent
  // Why Send can't be pressed, in the order the person would meet it: the box is locked, sending is held, the message is on its way, nothing is written.
  // The box's own reason (locked or held) is printed under it and describes the buttons too, so it is not said again.
  const sendReason = locked
    ? t("lockedUnavailable")
    : held
      ? t("lockedHeld")
      : state === "sending"
        ? t("lockedSending")
        : state === "streaming"
          ? t("lockedStreaming")
          : !hasContent
            ? t("lockedEmpty")
            : undefined

  const items: MenuItem[] = React.useMemo(() => {
    if (!trigger) return []
    const q = trigger.query.toLowerCase()
    if (trigger.char === "/") {
      return commands
        .filter((c) => c.name.toLowerCase().startsWith(q))
        .map((command) => ({ type: "command" as const, command }))
    }
    const taken = new Set(references.map((r) => `${r.kind}:${r.name}`))
    return mentions
      .filter((o) => !o.entity || !taken.has(`${o.entity.kind}:${o.entity.name}`))
      .filter((o) => o.label.toLowerCase().includes(q) || o.entity?.name.toLowerCase().includes(q))
      .slice(0, 8)
      .map((option) => ({ type: "mention" as const, option }))
  }, [trigger, commands, mentions, references])

  const menuOpen = trigger !== null && items.length > 0
  const triggerKey = trigger ? `${trigger.char}${trigger.query}` : null
  const active = picked.for === triggerKey ? picked.index : 0
  const setActive = (next: (current: number) => number) => setPicked({ for: triggerKey, index: next(active) })

  const syncTrigger = () => {
    const el = textarea.current
    if (!el) return
    setTrigger(findTrigger(el.value, el.selectionStart))
  }

  // Where the caret goes once a replaced value renders, with the value and references it was set against. Applied in a
  // layout effect on the render where either has changed, so keystrokes typed afterwards are never moved.
  const pendingCaret = React.useRef<{ at: number; value: string; references: EntityRef[] } | null>(null)
  React.useLayoutEffect(() => {
    const el = textarea.current
    const pending = pendingCaret.current
    if (!el || !pending || (pending.value === value && pending.references === references)) return
    el.setSelectionRange(pending.at, pending.at)
    pendingCaret.current = null
  })

  // A chip removed while focus is in it takes focus with it: once it has gone, focus goes to the chip that took its
  // place, the one before it when it was the last, or the text box when none is left. Never to the page.
  const tray = React.useRef<HTMLDivElement>(null)
  const removing = React.useRef<{ el: Element; index: number } | null>(null)
  const trayControls = () =>
    Array.from(tray.current?.querySelectorAll<HTMLElement>("button, [tabindex]") ?? []).filter((el) => !el.closest("[data-leaving]"))
  const keepFocus = () => {
    const from = document.activeElement
    const index = from ? trayControls().findIndex((el) => el === from) : -1
    removing.current = from && index >= 0 ? { el: from, index } : null
  }
  React.useLayoutEffect(() => {
    const was = removing.current
    if (!was) return
    if (was.el.isConnected) {
      // Still there (the app hasn't removed it yet, or kept it): wait while it has focus, else let it be.
      if (document.activeElement !== was.el) removing.current = null
      return
    }
    removing.current = null
    const focused = document.activeElement
    if (focused && focused !== document.body) return
    const left = trayControls()
    ;(left[was.index] ?? left[was.index - 1] ?? textarea.current)?.focus()
  })

  const replaceTrigger = (text: string) => {
    if (!trigger) return
    const el = textarea.current
    const caret = el?.selectionStart ?? value.length
    const next = value.slice(0, trigger.start) + text + value.slice(caret)
    pendingCaret.current = { at: trigger.start + text.length, value, references }
    onValueChange(next)
    setTrigger(null)
    el?.focus()
  }

  const choose = (item: MenuItem) => {
    if (item.type === "command") {
      replaceTrigger(`/${item.command.name} `)
    } else if (item.option.unavailable) {
      // It can't be chosen: the menu stays, with the reason on the option.
      return
    } else if (item.option.onChoose) {
      replaceTrigger("")
      item.option.onChoose()
    } else if (item.option.entity) {
      onReferencesChange?.([...references, item.option.entity])
      replaceTrigger("")
    } else {
      replaceTrigger(`@${item.option.label} `)
    }
  }

  const submit = () => {
    if (!canSend) return
    onSubmit(value.trim(), references)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // A locked box can be focused and read, but no key changes the message: Backspace keeps its chips.
    if (locked) return
    // An input method's Enter picks its candidate: it never sends, and never picks a mention or command.
    if (isComposingKey(e)) return
    if (menuOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        setActive((a) => (a + 1) % items.length)
        return
      }
      if (e.key === "ArrowUp") {
        e.preventDefault()
        setActive((a) => (a - 1 + items.length) % items.length)
        return
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault()
        choose(items[active]!)
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        setTrigger(null)
        return
      }
    }
    if (e.key === "Backspace" && value === "" && references.length > 0) {
      onReferencesChange?.(references.slice(0, -1))
      return
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  }

  const production = !!scope?.production
  const inline = layout === "inline"
  const rows = Number.isFinite(maxRows) ? Math.max(1, Math.floor(maxRows)) : 6
  const noteId = `${id}-note`
  // The box's own reason first, then the app's note: both describe the box and Send.
  const reasonId = locked ? `${id}-locked` : held ? `${id}-held` : undefined
  const describedBy = note ? (reasonId ? `${reasonId} ${noteId}` : noteId) : reasonId
  const listId = `${id}-menu`
  const optionId = (i: number) => `${id}-opt-${i}`

  const textBox = (
    <textarea
      ref={setTextarea}
      id={id}
      rows={1}
      value={value}
      // Read-only, not disabled: a locked box keeps focus and its text can be read and copied; the reason below describes it.
      readOnly={Boolean(locked)}
      aria-disabled={locked ? true : undefined}
      placeholder={locked ? undefined : placeholder}
      onChange={(e) => {
        onValueChange(e.target.value)
        requestAnimationFrame(syncTrigger)
      }}
      enterKeyHint="send"
      onKeyDown={onKeyDown}
      onKeyUp={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") syncTrigger()
      }}
      onClick={syncTrigger}
      onBlur={() => setTrigger(null)}
      onPaste={(e) => {
        // Pasted files (a screenshot, files copied in Finder) attach; pasted text is typed as usual.
        const files = Array.from(e.clipboardData?.files ?? [])
        if (!files.length || !canAttach) return
        onAttach!(files)
        if (!e.clipboardData.getData("text/plain")) e.preventDefault()
      }}
      aria-controls={menuOpen ? listId : undefined}
      aria-activedescendant={menuOpen ? optionId(active) : undefined}
      aria-autocomplete="list"
      aria-describedby={describedBy}
      style={inline ? ({ "--cd-composer-rows": rows } as React.CSSProperties) : undefined}
      className={cn(
        inline
          ? "block max-h-[calc(var(--cd-composer-rows,6)*1lh+0.625rem)] min-h-0 min-w-0 flex-1 resize-none not-supports-[field-sizing:content]:resize-y bg-transparent px-2 py-1.25 text-[length:max(var(--cd-field-floor,0px),--theme(--text-prose))]/[var(--tw-leading,--theme(--text-prose--line-height))] outline-none [field-sizing:content] placeholder:text-faint-foreground aria-disabled:cursor-not-allowed"
          : "block max-h-60 min-h-12 w-full resize-none not-supports-[field-sizing:content]:resize-y bg-transparent px-(--cd-row-px,1rem) pt-3 pb-1 text-[length:max(var(--cd-field-floor,0px),--theme(--text-prose))] leading-relaxed outline-none [field-sizing:content] placeholder:text-faint-foreground aria-disabled:cursor-not-allowed",
        // Locked and empty, the box folds to a strip above the reason; still focusable, it draws its own focus ring
        // since the root's border alone barely changes.
        !inline && locked && !value && "min-h-0 h-3 pt-3 pb-0 rounded-t-2xl focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/80"
      )}
    />
  )

  const attachControl = onAttach && (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={accept}
        tabIndex={-1}
        aria-label={t("attachFiles")}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          if (files.length) onAttach(files)
          e.target.value = ""
        }}
      />
      {/* Disabled, not closed by `open`: the tooltip stays uncontrolled when the composer locks. Locked says why. */}
      <Tooltip disabled={Boolean(locked)} describes={false}>
        <Locked reason={locked ? sendReason : undefined}>
          <TooltipTrigger aria-describedby={locked ? `${id}-locked` : undefined} render={
            <button
              type="button"
              aria-label={t("attachFiles")}
              onClick={() => fileInput.current?.click()}
              className="flex size-(--cd-control-h-sm,2rem) items-center justify-center rounded-lg text-muted-foreground cd-tint hover:bg-accent hover:text-foreground data-[locked]:cursor-not-allowed data-[locked]:opacity-40 data-[locked]:hover:bg-transparent data-[locked]:hover:text-muted-foreground"
            >
              <Paperclip className="size-4" />
            </button>
          } />
        </Locked>
        <TooltipContent>{t("attachFiles")}</TooltipContent>
      </Tooltip>
    </>
  )

  const scopePill = scope && (
    // With nothing to open it is a label, not a button that does nothing.
    <ScopeChip
      onClick={onScopeClick}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs cd-tint",
        onScopeClick && "hover:bg-accent",
        production ? "bg-warning-weak text-warning-text hover:bg-warning-weak" : "text-muted-foreground"
      )}
    >
      {production ? <TriangleAlert aria-hidden className="size-3 shrink-0" /> : <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />}
      <span className="truncate">
        <bdi>{neutralizeBidi(scope.environment)}</bdi>
        {separator}
        {production ? t("production") : <bdi>{neutralizeBidi(scope.detail) ?? t("nonProduction")}</bdi>}
      </span>
    </ScopeChip>
  )

  const sendControl = state === "streaming" && onStop ? (
    <button
      type="button"
      aria-label={t("stop")}
      onClick={onStop}
      style={sendMotion}
      className={cn("ms-auto flex size-(--cd-control-h-sm,2rem) items-center justify-center bg-foreground text-background cd-press", hints && !inline && "@lg:ms-1", sendShape === "round" ? "rounded-full" : "rounded-lg")}
    >
      <Square className="size-3 fill-current" />
    </button>
  ) : (
    <Locked reason={sendReason} className={cn("ms-auto", hints && !inline && "@lg:ms-1")}>
      <button
        type="button"
        aria-label={sendLabel ?? t("send")}
        aria-describedby={describedBy}
        onClick={submit}
        aria-busy={state === "sending"}
        style={sendMotion}
        className={cn("ms-auto flex size-(--cd-control-h-sm,2rem) items-center justify-center bg-primary text-primary-foreground cd-press hover:bg-primary-hover data-[locked]:cursor-not-allowed data-[locked]:opacity-30 data-[locked]:hover:bg-primary data-[locked]:active:scale-100", hints && !inline && "@lg:ms-1", sendShape === "round" ? "rounded-full" : "rounded-lg")}
      >
        {state === "sending" ? <LoaderCircle style={sendingMotion} className="size-4 cd-live-spin" /> : <ArrowUp className="size-4" strokeWidth={2.5} />}
      </button>
    </Locked>
  )

  return (
    <div
      data-slot="composer"
      data-dragging={dragDepth > 0 || undefined}
      className={cn("@container relative", className)}
      onDragEnter={(e) => {
        if (!canAttach || !hasFiles(e)) return
        e.preventDefault()
        setDragDepth((d) => d + 1)
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return
        // Always claim a file drag, so a drop that can't attach doesn't open the file in place of the app.
        e.preventDefault()
        e.dataTransfer.dropEffect = canAttach ? "copy" : "none"
      }}
      onDragLeave={() => setDragDepth((d) => Math.max(0, d - 1))}
      onDrop={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        setDragDepth(0)
        if (!canAttach) return
        const files = Array.from(e.dataTransfer.files)
        if (files.length) onAttach!(files)
      }}
    >
      {dragDepth > 0 && (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--cd-primary-mark,var(--primary))] bg-card/90 text-sm font-medium text-accent-text">
          {t("dropFiles")}
        </div>
      )}
      {menuOpen && (
        <div
          id={listId}
          role="listbox"
          aria-label={trigger?.char === "/" ? t("commands") : t("mentions")}
          style={menuMotion}
          className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-xl border bg-popover p-1 shadow-float [--cd-overlay-distance:0.25rem] [--cd-side-y:1] cd-overlay"
        >
          {items.map((item, i) => {
            const group = groupOf(item, t("commands"))
            const prev = items[i - 1]
            const header = !prev || groupOf(prev, t("commands")) !== group ? group : null
            const Icon = item.type === "mention" && item.option.entity ? kindOf(item.option.entity.kind).Icon : null
            const unavailable = item.type === "mention" ? item.option.unavailable : undefined
            return (
              <React.Fragment key={item.type === "command" ? item.command.id : item.option.id}>
                {header && <p className="px-2 pt-2 pb-1 text-2xs font-medium text-faint-foreground">{neutralizeBidi(header)}</p>}
                <div
                  id={optionId(i)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  aria-disabled={unavailable ? true : undefined}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    choose(item)
                  }}
                  onMouseMove={() => setActive(() => i)}
                  className={cn("flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent", unavailable ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer")}
                >
                  {item.type === "command" ? (
                    <>
                      <span className="font-mono text-xs text-accent-text">/<bdi>{neutralizeBidi(item.command.name)}</bdi></span>
                      {item.command.args && <span className="font-mono text-xs text-faint-foreground">{neutralizeBidi(item.command.args)}</span>}
                      <span className="ms-auto truncate text-xs text-muted-foreground">{neutralizeBidi(item.command.description)}</span>
                    </>
                  ) : (
                    <>
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        {Icon ? <Icon className="size-3.5" /> : <span className="text-xs">@</span>}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{neutralizeBidi(item.option.label)}</span>
                        {unavailable ? (
                          <span data-slot="composer-unavailable" className="block text-2xs text-muted-foreground">
                            {neutralizeBidi(unavailable)}
                          </span>
                        ) : (
                          (item.option.description ?? item.option.entity?.name) !== item.option.label &&
                          (item.option.description ?? item.option.entity?.name) && (
                            <span className="block truncate font-mono text-2xs text-faint-foreground">{neutralizeBidi(item.option.description ?? item.option.entity?.name)}</span>
                          )
                        )}
                      </span>
                      {item.option.status && (
                        <span data-slot="composer-status" className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                          <span
                            aria-hidden
                            className={cn(
                              "size-1.5 rounded-full",
                              item.option.status.tone === "success" ? "bg-success" : item.option.status.tone === "warning" ? "bg-warning" : "bg-faint-foreground"
                            )}
                          />
                          {neutralizeBidi(item.option.status.label)}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </React.Fragment>
            )
          })}
        </div>
      )}

      <div
        className={cn(
          "rounded-2xl border bg-card shadow-raised cd-tint focus-within:border-border-strong focus-within:shadow-float",
          locked && "bg-muted shadow-none"
        )}
      >
        {(references.length > 0 || attachments.length > 0 || referenceMotion.leaving.length > 0 || attachmentMotion.leaving.length > 0) && (
          <div ref={tray} role="group" aria-label={t("tray")} data-slot="composer-tray" className="flex flex-wrap gap-1.5 px-3 pt-3">
            {references.map((r) => (
              <EntityChip
                key={referenceKey(r)}
                entity={r}
                onRemove={(e) => {
                  keepFocus()
                  onReferencesChange?.(references.filter((x) => x !== e))
                }}
                style={chipMotion}
                className={cn(referenceArrived(referenceKey(r)) && "cd-pop")}
              />
            ))}
            {referenceMotion.leaving.map((r) => (
              <LeavingChip key={`leaving:${referenceKey(r)}`} onDone={() => referenceMotion.left(r)}>
                <EntityChip entity={r} />
              </LeavingChip>
            ))}
            {attachments.map((a) => (
              <AttachmentChip
                key={a.id}
                attachment={a}
                onRemove={
                  onRemoveAttachment &&
                  ((removed) => {
                    keepFocus()
                    onRemoveAttachment(removed)
                  })
                }
                style={chipMotion} className={cn(attachmentArrived(a.id) && "cd-pop")} />
            ))}
            {attachmentMotion.leaving.map((a) => (
              <LeavingChip key={`leaving:${a.id}`} onDone={() => attachmentMotion.left(a)}>
                <AttachmentChip attachment={a} />
              </LeavingChip>
            ))}
          </div>
        )}

        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        {inline ? (
          <div data-slot="composer-row" className="flex items-end gap-1.5 p-1.5">
            {attachControl}
            {textBox}
            {tools}
            {sendControl}
          </div>
        ) : (
          textBox
        )}
        {locked && (
          <p id={`${id}-locked`} className="flex items-center gap-1.5 px-4 pb-1 text-sm text-muted-foreground">
            {locked.kind === "offline" ? neutralizeBidi(locked.reason) ?? t("offline") : neutralizeBidi(locked.reason)}
          </p>
        )}
        {held && (
          <p id={`${id}-held`} data-slot="composer-held" className="px-4 pb-1 text-sm text-muted-foreground">
            {neutralizeBidi(held.reason)}
          </p>
        )}

        {!inline && (
          <div className="flex items-center gap-1.5 px-2 pt-1 pb-2">
            {attachControl}

            {tools}

            {scopePill}

            {hints && (
              // Only what this composer can do: @ and / are named only when there's something for them to offer.
              <span className="ms-auto hidden text-2xs text-faint-foreground @lg:inline">
                {place(t("hintItem"), { keys: <kbd className="font-sans">↵</kbd>, action: t("hintSend") })}
                {separator}
                {place(t("hintItem"), { keys: <kbd className="font-sans">⇧↵</kbd>, action: t("hintNewLine") })}
                {mentions.length > 0 && (
                  <>
                    {separator}
                    {place(t("hintItem"), { keys: <kbd className="font-sans">@</kbd>, action: t("hintMention") })}
                  </>
                )}
                {commands.length > 0 && (
                  <>
                    {separator}
                    {place(t("hintItem"), { keys: <kbd className="font-sans">/</kbd>, action: t("hintCommand") })}
                  </>
                )}
              </span>
            )}

            {sendControl}
          </div>
        )}
      </div>
      {(note || (inline && scope)) && (
        <div data-slot="composer-note" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-(--cd-row-px,1rem) pt-1.5 text-xs text-muted-foreground">
          {inline && scopePill}
          {/* A div, not a <p>: the note can hold block content. */}
          {note && <div id={noteId}>{note}</div>}
        </div>
      )}
    </div>
  )
}

/** The environment chip: a button when the app gives it somewhere to go, otherwise just the label. */
function ScopeChip({ onClick, className, children }: { onClick?: (() => void) | undefined; className: string; children: React.ReactNode }) {
  return onClick ? (
    <button type="button" onClick={onClick} className={className}>
      {children}
    </button>
  ) : (
    <span className={className}>{children}</span>
  )
}

export { Composer }
