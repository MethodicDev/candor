"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { directionOf, useFormat, useLocale, useStrings, type DateStyle } from "@/registry/foundation/locale"

/** RelativeTime's fixed words; override them under `relativeTime` in LocaleProvider's `strings`. */
export const relativeTimeStrings = {
  justNow: "just now",
  unknown: "Time not known",
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
]

const dayFormats = new Map<string, Intl.DateTimeFormat>()

/** The calendar date and wall-clock time a time falls on in `zone` (the browser's when undefined or not a zone). */
function calendarDate(time: number, zone: string | undefined): { year: number; month: number; day: number; clock: number } {
  let format = dayFormats.get(zone ?? "")
  if (!format) {
    const fields = { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" } as const
    try {
      format = new Intl.DateTimeFormat("en-US", { ...fields, ...(zone && { timeZone: zone }) })
    } catch {
      format = new Intl.DateTimeFormat("en-US", fields)
    }
    dayFormats.set(zone ?? "", format)
  }
  const parts = format.formatToParts(time)
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  // The time of day, in ms, to tell whether it has come round again.
  const clock = ((part("hour") % 24) * 3600 + part("minute") * 60 + part("second")) * 1000 + (((time % 1000) + 1000) % 1000)
  return { year: part("year"), month: part("month"), day: part("day"), clock }
}

type Wall = ReturnType<typeof calendarDate>

/**
 * Whole calendar months from `a` to `b` (b later): the same day of the month and time of day must have come round. In a
 * month without that day, its last day stands in (31 January's month is complete on 28 or 29 February).
 */
function wholeMonths(a: Wall, b: Wall): number {
  const months = (b.year - a.year) * 12 + (b.month - a.month)
  // Days in b's month: day 0 of the month after it.
  const day = Math.min(a.day, new Date(Date.UTC(b.year, b.month, 0)).getUTCDate())
  return b.day < day || (b.day === day && b.clock < a.clock) ? months - 1 : months
}

/**
 * "5 minutes ago", "in 6 days", in the locale (the runtime's own when left out). `bare` drops the direction for tight
 * spaces: "5 minutes". A date that can't be read gives "". From a day on, the words count the calendar in `timeZone`
 * (the browser's when left out): days are calendar days, so Monday 23:00 seen at Wednesday 00:30 is "2 days ago", not
 * "yesterday"; months and years are the whole calendar months and years that have passed there, the same day of the
 * month and time of day come round again (in a month without that day, its last day stands in, so 31 January's month
 * is complete on 28 February). "last month" and "last year" are said only for the calendar month or year before this
 * one, so 15 January seen on 10 March is "1 month ago". Under a whole month it is weeks: those days divided by 7, always said with a number
 * ("4 weeks ago", never "last week"), since they don't follow the calendar's weeks.
 */
export function formatRelative(
  date: Date,
  now = new Date(),
  {
    locale,
    justNow = relativeTimeStrings.justNow,
    bare = false,
    numeric = "auto",
    timeZone,
  }: { locale?: string | undefined; justNow?: string | undefined; bare?: boolean | undefined; numeric?: "auto" | "always" | undefined; timeZone?: string | undefined } = {}
) {
  const seconds = Math.round((date.getTime() - now.getTime()) / 1000)
  // A date or clock that can't be read is not known: nothing to say, rather than a throw or "NaN seconds".
  if (!Number.isFinite(seconds)) return ""
  if (Math.abs(seconds) < 10) return justNow
  let unit: Intl.RelativeTimeFormatUnit = "second"
  let n = seconds
  let words = numeric
  if (Math.abs(seconds) >= 86_400) {
    const then = calendarDate(date.getTime(), timeZone)
    const at = calendarDate(now.getTime(), timeZone)
    const calendar = (Date.UTC(then.year, then.month - 1, then.day) - Date.UTC(at.year, at.month - 1, at.day)) / 86_400_000
    // 24 hours or more is at least one calendar day away, even across a 25-hour day.
    const days = calendar === 0 ? Math.sign(seconds) : calendar
    const sign = Math.sign(seconds)
    const months = sign * (sign < 0 ? wholeMonths(then, at) : wholeMonths(at, then))
    const years = Math.trunc(months / 12)
    if (years !== 0) {
      unit = "year"
      n = years
      // "last year" names the calendar year before this one; a whole year that isn't it is "1 year ago".
      if (then.year - at.year !== n) words = "always"
    } else if (months !== 0) {
      unit = "month"
      n = months
      if ((then.year - at.year) * 12 + (then.month - at.month) !== n) words = "always"
    } else if (Math.abs(days) >= 7) {
      unit = "week"
      n = Math.round(days / 7)
      words = "always"
    } else {
      unit = "day"
      n = days
    }
  } else {
    for (const [u, size] of units) {
      if (Math.abs(seconds) >= size || u === "second") {
        unit = u
        n = Math.round(seconds / size)
        break
      }
    }
  }
  return bare
    ? new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(Math.abs(n))
    : new Intl.RelativeTimeFormat(locale, { numeric: words }).format(n, unit)
}

/*
 * One shared clock for every relative time on the page: one timer, however many times are shown, ticking every 30
 * seconds while any is mounted. A read between ticks still gets the current time: the shared value is taken afresh when
 * it's a second or more old, or when the clock has gone back, so a time that mounts after the last tick (or after
 * every other one unmounted) never shows an earlier clock. Reads within the same second get the same value, as
 * useSyncExternalStore needs. During server rendering (and React's hydration pass) there's no "now" to read, so useNow
 * returns null and components show a fixed date until the browser takes over. That keeps server and browser output
 * identical, and lets frameworks prerender pages without reading the clock.
 */
const listeners = new Set<() => void>()
let now = 0
let timer: ReturnType<typeof setInterval> | undefined

function read() {
  const current = Date.now()
  if (current - now >= 1000 || current < now) now = current
  return now
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  if (!timer) {
    timer = setInterval(() => {
      now = Date.now()
      listeners.forEach((l) => l())
    }, 30_000)
  }
  return () => {
    listeners.delete(onChange)
    if (!listeners.size) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

/** The current time in milliseconds, to within a second, updated every 30 seconds; null while rendering on the server. */
export function useNow(): number | null {
  return React.useSyncExternalStore(subscribe, read, () => null)
}

// Draws the `data-mark` direction mark before the words, with empty alternative text.
const markClass = "before:content-[attr(data-mark)_/_'']"

// Letters of the scripts written right to left, and the marks that say right to left (RLM, ALM).
const rightToLeft = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\u200F\u061C]/u
// The first character that sets a direction: a letter (of any script) or a direction mark. Digits and punctuation don't.
const strong = /[\p{L}\u200E\u200F\u061C]/u

/**
 * The mark for the words shown: U+200F when their first letter (or direction mark) is written right to left, U+200E
 * when it is written left to right, and the locale's direction when they have no letter at all. It is read from the
 * words, not the locale, since "just now" and "Time not known" are the app's strings, in whatever language it gives.
 * The words are the same on the server and in the browser's first pass, so the mark is too.
 */
function markFor(words: string, fallback: () => "ltr" | "rtl"): string {
  const first = strong.exec(words)?.[0]
  const rtl = first === undefined ? fallback() === "rtl" : rightToLeft.test(first)
  return rtl ? "\u200F" : "\u200E"
}

/**
 * "3 minutes ago" / "in 6 days", kept fresh, with the exact time on hover. Shows the date until the clock is known.
 * `bare` shows "3 minutes" and still names the whole phrase, "3 minutes ago", to a screen reader.
 * `format` shows an absolute time instead ("5 Nov 2026, 14:03"), in the locale, with the same server-safe gate.
 * The words start with a direction mark for their own direction (U+200E, or U+200F for Arabic, Hebrew and the like,
 * from their first letter; the locale's when they have none), drawn before them and kept from screen readers, so on a page that runs the other way they keep their order:
 * "4 weeks ago" stays "4 weeks ago" on a right-to-left page, and "Last ran 4 weeks ago" stays in order too.
 */
function RelativeTime({
  date,
  bare = false,
  format = "relative",
  className,
}: {
  /** When it happened. Shown as "5 minutes ago", with the exact time on hover. */
  date: Date | string
  /** Drop "ago" and "in", for tight spaces: "5 minutes". Assistive technology still gets the direction. */
  bare?: boolean | undefined
  /** "relative" (the default), or an absolute "date", "datetime" or "time" in the locale. */
  format?: "relative" | DateStyle | undefined
  className?: string | undefined
}) {
  const d = typeof date === "string" ? new Date(date) : date
  const current = useNow()
  const fmt = useFormat()
  const { timeZone } = useLocale()
  const t = useStrings("relativeTime", relativeTimeStrings)
  // The locale's direction (the runtime's own when none is set), for words with no letter to tell: "2026-11-06", "14:03".
  const fallback = () => directionOf(fmt.tag ?? new Intl.RelativeTimeFormat().resolvedOptions().locale)
  // A date that can't be read is unknown: say so, with no machine-readable time and no title, rather than throwing.
  if (!Number.isFinite(d.getTime())) {
    const unknown = t("unknown")
    return (
      <time data-slot="relative-time" data-mark={markFor(unknown, fallback)} className={cn(markClass, className)}>
        {unknown}
      </time>
    )
  }
  const text =
    format !== "relative"
      ? fmt.date(d, format)
      : current === null
        ? d.toISOString().slice(0, 10)
        : formatRelative(d, new Date(current), { locale: fmt.tag, justNow: t("justNow"), bare, timeZone })
  // A bare time ("2 days") is read aloud without its direction, so a screen reader hears the whole phrase ("2 days ago")
  // while the page keeps the short one. "always" keeps the number ("1 day ago", not "yesterday"), so the spoken words match the shown ones.
  const spoken =
    bare && format === "relative" && current !== null ? formatRelative(d, new Date(current), { locale: fmt.tag, justNow: t("justNow"), numeric: "always", timeZone }) : text
  return (
    <time data-slot="relative-time" data-mark={markFor(text, fallback)} dateTime={d.toISOString()} title={current === null ? undefined : fmt.date(d, "datetime")} className={cn(markClass, className)}>
      {spoken === text ? (
        text
      ) : (
        <>
          <span aria-hidden>{text}</span>
          <span className="sr-only">{spoken}</span>
        </>
      )}
    </time>
  )
}

export { RelativeTime }
