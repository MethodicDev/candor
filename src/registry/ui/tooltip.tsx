"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"
import { useDirection } from "@base-ui/react/direction-provider"
import { LayerPortal, LayerRoot, layerClass, useLayerRoot } from "@/registry/foundation/layer"
import { motion } from "@/registry/foundation/motion"

/**
 * @motion overlay:open The tooltip fades in and scales up a little from the control it describes once the delay has
 * passed, and fades out when the pointer or focus leaves. Under reduced motion it is a short fade.
 */
const openMotion = motion("tooltip", "open", "overlay")

type TooltipTiming = Pick<TooltipPrimitive.Provider.Props, "delay" | "closeDelay" | "timeout"> & { disableHoverablePopup?: boolean | undefined }

// The TooltipProvider above, if any: a lone Tooltip supplies its own when there is none, and a nested provider takes
// the outer one's timing for any setting it leaves out.
const HasProvider = React.createContext<TooltipTiming | null>(null)

/**
 * Tooltip timing for everything below it, in Base UI's names: `delay` before a tooltip opens, `closeDelay` before it
 * closes, and `timeout`, the window in which the next tooltip opens at once. A setting left out keeps what a
 * TooltipProvider above set; with none above, tooltips open at once (`delay` 0) and Base UI's defaults apply to the rest.
 */
function TooltipProvider({
  delay,
  closeDelay,
  timeout,
  disableHoverablePopup,
  ...props
}: TooltipPrimitive.Provider.Props & {
  /** Closes each tooltip as the pointer leaves its trigger, even towards the tooltip. Left out, false (or what a provider above set). */
  disableHoverablePopup?: boolean | undefined
}) {
  const outer = React.useContext(HasProvider)
  const open = delay ?? outer?.delay ?? 0
  const close = closeDelay ?? outer?.closeDelay
  const skip = timeout ?? outer?.timeout
  const hoverable = disableHoverablePopup ?? outer?.disableHoverablePopup
  const timing = React.useMemo<TooltipTiming>(
    () => ({ delay: open, closeDelay: close, timeout: skip, disableHoverablePopup: hoverable }),
    [open, close, skip, hoverable]
  )
  return (
    <HasProvider.Provider value={timing}>
      <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={open} closeDelay={close} timeout={skip} {...props} />
    </HasProvider.Provider>
  )
}

/**
 * Whether a TooltipProvider is above. `Locked` draws its tooltip bare under one, so it joins that group (moving from
 * one tooltip to the next still skips the delay), and inside its own provider when there is none. The answer depends
 * on the tree, not on any setting, so a setting that arrives later never changes what is drawn.
 */
function useTooltipProviderAbove(): boolean {
  return React.useContext(HasProvider) !== null
}

// The open tooltip's id, for its trigger's `aria-describedby`; null while it is closed. Base UI doesn't link the two.
const Describes = React.createContext<string | null>(null)

/** Works with or without a TooltipProvider above; an app-level one sets the delay for all. */
function Tooltip({
  onOpenChange,
  disableHoverablePopup,
  open,
  defaultOpen,
  describes: describesTrigger = true,
  ...props
}: TooltipPrimitive.Root.Props & {
  /**
   * Whether the open tooltip describes its trigger to screen readers (`aria-describedby`). Left out, true. Set it false
   * only when the trigger already carries the same words, as `Locked` does with its reason, so they aren't read twice.
   */
  describes?: boolean | undefined
}) {
  // Whether it is open, as the app says (`open`) or as Base UI reported last; it decides whether the trigger is described.
  const [shown, setShown] = React.useState(defaultOpen ?? false)
  const layer = useLayerRoot((next: boolean, details: TooltipPrimitive.Root.ChangeEventDetails) => {
    onOpenChange?.(next, details)
    if (!details.isCanceled) setShown(next)
  })
  const timing = React.useContext(HasProvider)
  const id = React.useId()
  const root = (
    <Describes.Provider value={describesTrigger && (open ?? shown) ? id : null}>
      <LayerRoot anchor={layer.anchor}>
        <TooltipPrimitive.Root
          data-slot="tooltip"
          onOpenChange={layer.onOpenChange}
          disableHoverablePopup={disableHoverablePopup ?? timing?.disableHoverablePopup}
          open={open}
          defaultOpen={defaultOpen}
          {...props}
        />
      </LayerRoot>
    </Describes.Provider>
  )
  return timing !== null ? root : <TooltipProvider>{root}</TooltipProvider>
}

/**
 * The control the tooltip describes. While the tooltip is open, the control is described by it (`aria-describedby`, after
 * any description of the control's own), as a screen reader expects. A control given through `render` keeps its own
 * `data-slot`; only the trigger's own button has `data-slot="tooltip-trigger"`.
 */
function TooltipTrigger({ className, render, ...props }: Omit<TooltipPrimitive.Trigger.Props, "className"> & { className?: string | undefined }) {
  // The provider's delay, so a trigger doesn't fall back to Base UI's own 600 ms.
  const timing = React.useContext(HasProvider)
  const describes = React.useContext(Describes)
  const own = (props["aria-describedby"] ?? (React.isValidElement<{ "aria-describedby"?: string | undefined }>(render) ? render.props["aria-describedby"] : undefined)) as
    | string
    | undefined
  const describedBy = describes ? (own ? `${own} ${describes}` : describes) : own
  const drawn =
    describes && React.isValidElement<{ "aria-describedby"?: string | undefined }>(render)
      ? React.cloneElement(render, { "aria-describedby": describedBy })
      : render
  return (
    <TooltipPrimitive.Trigger
      // A control handed over through `render` (a Button, a Switch) keeps its own `data-slot`: the theme and the
      // forced-colour rules find it by that. Only the trigger's own button is the tooltip's. (Locked goes around a
      // trigger, never in `render`: it passes on nothing the trigger gives it.)
      {...(React.isValidElement(render) ? null : { "data-slot": "tooltip-trigger" })}
      delay={timing?.delay}
      closeDelay={timing?.closeDelay}
      className={className}
      render={drawn}
      {...props}
      aria-describedby={describedBy}
    />
  )
}

// Every element `useTruncated` watches, measured again when its box changes or web fonts load: one observer for all.
const cutWatch = new Map<Element, () => void>()
let cutObserver: ResizeObserver | undefined
let cutFonts = false
function remeasureAll() {
  for (const measure of cutWatch.values()) measure()
}
function watchCut(el: Element, measure: () => void): () => void {
  cutWatch.set(el, measure)
  if (!cutObserver && typeof ResizeObserver !== "undefined") cutObserver = new ResizeObserver((entries) => entries.forEach((e) => cutWatch.get(e.target)?.()))
  cutObserver?.observe(el)
  const fonts = (document as { fonts?: FontFaceSet | undefined }).fonts
  if (fonts && !cutFonts) {
    cutFonts = true
    fonts.addEventListener("loadingdone", remeasureAll)
  }
  return () => {
    cutWatch.delete(el)
    cutObserver?.unobserve(el)
  }
}

/**
 * Whether the text in an element is cut: wider than its box (`truncate`) or taller (`line-clamp-*`). Give `ref` to the
 * element that cuts its text, and `text` so a change of words alone is measured again; it is measured again too when
 * the element's size changes and when web fonts load. False until measured, and on the server. Pair it with a Tooltip
 * that shows the whole text only while it is cut, turned off (`disabled`) rather than left out so the control isn't
 * drawn anew, with `describes={false}`: the text it shows is the control's name already.
 *
 * ```tsx
 * const [nameRef, cut] = useTruncated<HTMLElement>(name)
 * <Tooltip describes={false} disabled={!cut}>
 *   <TooltipTrigger disabled={!cut} render={<button type="button"><bdi ref={nameRef} className="truncate">{name}</bdi></button>} />
 *   <TooltipContent><bdi>{name}</bdi></TooltipContent>
 * </Tooltip>
 * ```
 *
 * @keywords ellipsis, overflow, clamp, full-name
 */
function useTruncated<T extends HTMLElement = HTMLElement>(text?: string | undefined): readonly [(el: T | null) => void, boolean] {
  const [el, setEl] = React.useState<T | null>(null)
  const [cut, setCut] = React.useState(false)
  React.useLayoutEffect(() => {
    if (!el) return
    // GraphView's measure: a pixel's leeway, since a box's size is rounded.
    const measure = () => setCut(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
    measure()
    return watchCut(el, measure)
  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- new words are measured again though the box keeps its size
  }, [el, text])
  return [setEl, cut] as const
}

/** The short label a `Tooltip` shows on hover or focus. It repeats what the control's name already says and holds no action. */
function TooltipContent({
  className,
  style,
  side = "top",
  sideOffset = 4,
  align = "center",
  alignOffset,
  collisionPadding,
  children,
  ...props
}: Omit<TooltipPrimitive.Popup.Props, "className" | "style"> &
  Pick<TooltipPrimitive.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset" | "collisionPadding"> & {
    /** Classes, merged with Candor's. */
    className?: string | undefined
    /** Inline styles, merged over the part's motion chain. */
    style?: React.CSSProperties | undefined
  }) {
  const describes = React.useContext(Describes)
  const rtl = useDirection() === "rtl"
  return (
    <LayerPortal portal={TooltipPrimitive.Portal}>
      <TooltipPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={cn("isolate z-50", layerClass)}
      >
        <TooltipPrimitive.Popup
          id={describes ?? undefined}
          data-slot="tooltip-content"
          role="tooltip"
          style={{ ...openMotion, ...style }}
          className={cn(
            "z-50 w-fit origin-(--transform-origin) rounded-md bg-foreground px-3 py-1.5 text-xs text-balance text-background cd-overlay data-closed:cd-overlay-out",
            layerClass,
            className
          )}
          {...props}
        >
          {children}
          {/* Base UI places the arrow along the edge; this puts its centre 2px inside the edge facing the trigger, on
              every side. A logical side is placed by the direction Base UI positioned with, not the portal's. */}
          <TooltipPrimitive.Arrow
            className={cn(
              "z-50 size-2.5 rotate-45 rounded-[2px] bg-foreground fill-foreground data-[side=bottom]:-top-0.75 data-[side=left]:-right-0.75 data-[side=right]:-left-0.75 data-[side=top]:-bottom-0.75",
              rtl
                ? "data-[side=inline-end]:-right-0.75 data-[side=inline-start]:-left-0.75"
                : "data-[side=inline-end]:-left-0.75 data-[side=inline-start]:-right-0.75"
            )}
          />
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </LayerPortal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider, useTooltipProviderAbove, useTruncated }
