"use client"

import * as React from "react"
import { ChevronDown } from "lucide-react"
import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion"
import { cn } from "@/lib/utils"
import { motion } from "@/registry/foundation/motion"
import type { HeadingLevel } from "@/registry/foundation/heading-level"
import { useHeadingLevel } from "@/registry/foundation/heading-scope"

const openMotion = motion("accordion", "open", "reveal")

/**
 * A stack of headings that each open to reveal more. Pass `type="single"` (one open at a time; add `collapsible` so the
 * open one can be closed) or `type="multiple"`. Everything is closed until the person opens it, unless the app names
 * what starts open with `defaultValue` or `value`. Arrow keys move between headings, Home and End go to the first
 * and last, Space or Enter opens and closes.
 */
/** One heading open at a time. */
type SingleAccordion = {
  /** One item open at a time. */
  type: "single"
  /** Whether the open item can be closed, leaving none open. Defaults to false. */
  collapsible?: boolean | undefined
  /** The open item's value, when the app controls it; "" for none. */
  value?: string | undefined
  /** The item open at first, when the accordion keeps its own state. */
  defaultValue?: string | undefined
  /** Called with the open item's value ("" when the person closes it). */
  onValueChange?: ((value: string) => void) | undefined
}

/** Any number of headings open at once. */
type MultipleAccordion = {
  /** Several items may be open at once. */
  type: "multiple"
  collapsible?: undefined
  /** The open items' values, when the app controls them. */
  value?: string[] | undefined
  /** The items open at first, when the accordion keeps its own state. */
  defaultValue?: string[] | undefined
  /** Called with the open items' values. */
  onValueChange?: ((value: string[]) => void) | undefined
}

/**
 * Arrow keys between the headings, and Home and End to the first and last (Base UI follows the newer APG advice and
 * leaves them out; Candor kept them, so a long accordion is quick to move through).
 */
function moveBetweenHeadings(event: React.KeyboardEvent<HTMLDivElement>) {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"]
  const from = event.target
  if (!keys.includes(event.key) || !(from instanceof HTMLElement) || from.getAttribute("data-slot") !== "accordion-trigger") return
  // This accordion's own headings, not a nested one's.
  const headings = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-slot="accordion-trigger"]')].filter(
    (h) => h.closest('[data-slot="accordion"]') === event.currentTarget && !h.hasAttribute("disabled")
  )
  const at = headings.indexOf(from)
  if (at < 0) return
  const next = event.key === "Home" ? 0 : event.key === "End" ? headings.length - 1 : (at + (event.key === "ArrowDown" ? 1 : -1) + headings.length) % headings.length
  event.preventDefault()
  headings[next]?.focus()
}

const asList = (value: string | string[] | undefined) => (value === undefined ? undefined : Array.isArray(value) ? value : value ? [value] : [])

/** A list of sections that each open and close to show or hide their content, with one or several open at a time. */
function Accordion({
  type,
  collapsible = false,
  value,
  defaultValue,
  onValueChange,
  onKeyDown,
  className,
  ...props
}: Omit<AccordionPrimitive.Root.Props<string>, "className" | "value" | "defaultValue" | "onValueChange" | "multiple"> &
  (SingleAccordion | MultipleAccordion) & {
    className?: string | undefined
    /**
     * Every panel's `hiddenUntilFound`: closed panels stay in the page as `hidden="until-found"`, so find in page opens
     * the one holding the words. Off by default; one `AccordionContent` can set its own.
     */
    hiddenUntilFound?: boolean | undefined
  }) {
  const changed = onValueChange as ((value: string | string[]) => void) | undefined
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      multiple={type === "multiple"}
      value={asList(value)}
      defaultValue={asList(defaultValue)}
      onValueChange={(next, details) => {
        // A single accordion that isn't collapsible keeps one item open.
        if (type === "single" && !collapsible && next.length === 0) {
          details.cancel()
          return
        }
        changed?.(type === "multiple" ? next : (next[0] ?? ""))
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (!event.defaultPrevented) moveBetweenHeadings(event)
      }}
      className={className}
      {...props}
    />
  )
}

/** One heading and its panel. Give it a `value` that is unique in the accordion. */
function AccordionItem({ className, ...props }: Omit<AccordionPrimitive.Item.Props, "className"> & { className?: string | undefined }) {
  return <AccordionPrimitive.Item data-slot="accordion-item" className={cn("border-b border-border last:border-b-0", className)} {...props} />
}

/**
 * The heading that opens and closes its panel, with a chevron that turns over when open. Its children are the heading's
 * text. The button sits in a heading element (Base UI's `Accordion.Header`, drawn here, so the level is set here): one
 * level below the nearest `HeadingScope`, else `<h2>`, unless `headingLevel` says otherwise. 5.x drew `<h3>` always.
 */
function AccordionTrigger({
  className,
  children,
  headingLevel,
  ...props
}: Omit<AccordionPrimitive.Trigger.Props, "className"> & {
  /** Classes for the trigger, merged with Candor's. */
  className?: string | undefined
  /**
   * The level of the heading the trigger sits in. Left out, it is one below the nearest `HeadingScope`, else 2. Pass 3
   * to keep 5.x's `<h3>`, or the level below the heading the accordion sits under when no scope is round it.
   */
  headingLevel?: HeadingLevel | undefined
}) {
  const Heading = `h${useHeadingLevel(headingLevel)}` as const
  return (
    <AccordionPrimitive.Header className="flex" render={<Heading />}>
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "flex flex-1 items-start justify-between gap-4 rounded-md py-3 text-start text-sm font-medium outline-none cd-tint hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/80 disabled:pointer-events-none disabled:opacity-45 data-[locked]:cursor-not-allowed data-[locked]:opacity-45 [&[data-panel-open]>svg]:rotate-180",
          className
        )}
        {...props}
      >
        {children}
        <ChevronDown aria-hidden style={openMotion} className="pointer-events-none mt-0.5 size-4 shrink-0 text-muted-foreground cd-reveal-turn" />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

/**
 * The panel. It opens and closes to the height Base UI measured, so a change is seen settling rather than snapping;
 * data-motion="none" and the OS's reduced-motion setting make it snap.
 *
 * @motion reveal:open The panel grows to its full height when the person opens it and shrinks back when they close it.
 * What the app puts inside it doesn't move. Under reduced motion the panel snaps open or shut.
 */
function AccordionContent({
  className,
  children,
  style,
  forceMount,
  keepMounted,
  hiddenUntilFound,
  ...props
}: Omit<AccordionPrimitive.Panel.Props, "className" | "style"> & {
  /** Classes for the panel's content (inside the part that opens and closes). */
  className?: string | undefined
  /** Inline styles, merged over the part's motion chain. */
  style?: React.CSSProperties | undefined
  /** Keeps the panel in the page, hidden, while it is closed. The same as Base UI's `keepMounted`. */
  forceMount?: boolean | undefined
  /**
   * Keeps the closed panel in the page as `hidden="until-found"`, so the browser's find in page (and a link to text in
   * it) finds its words and opens it. Off by default: the closed content is then drawn, its effects run and it is in
   * the page's markup while closed, which an app may not want for heavy content. Where the browser has no
   * `until-found`, the content is hidden as usual and find in page doesn't reach it. It takes over from `forceMount`.
   */
  hiddenUntilFound?: boolean | undefined
}) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      keepMounted={keepMounted ?? forceMount}
      hiddenUntilFound={hiddenUntilFound}
      // cd-reveal reads Base UI's collapsible height, then the accordion panel's own.
      style={{ ...openMotion, ...style }}
      className="overflow-hidden text-sm data-open:cd-reveal data-closed:cd-reveal-out"
      {...props}
    >
      <div className={cn("pt-0 pb-4", className)}>{children}</div>
    </AccordionPrimitive.Panel>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
