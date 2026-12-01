type Unit = "second" | "minute" | "hour"

/** How a measured span reads: the locale it's in and its number format, as LocaleProvider's `useFormat()` gives them. */
export type ElapsedFormat = {
  /** The BCP 47 tag the list of units is joined in; undefined is the runtime's own locale. */
  tag: string | undefined
  /** A number in the locale, with Intl.NumberFormat's options. */
  number: (n: number, options?: Intl.NumberFormatOptions) => string
}

/**
 * A measured span of time in the locale: "4.2s" under ten seconds, "42s" under a minute, then "2m 5s", then "1h 2m 3s" from an hour. Rounded down,
 * so it never reads longer than what was measured. In a component, pass `useFormat()` from LocaleProvider. This module
 * has no `"use client"`, so a server component or a server-side replay can call it too, with a format of its own:
 * `formatElapsed(ms, { tag: "en-GB", number: (n, o) => new Intl.NumberFormat("en-GB", o).format(n) })`.
 *
 * @keywords duration
 */
export function formatElapsed(ms: number, format: ElapsedFormat): string {
  const s = Math.max(0, ms) / 1000
  const unit = (n: number, u: Unit, digits = 0) => format.number(n, { style: "unit", unit: u, unitDisplay: "narrow", minimumFractionDigits: digits, maximumFractionDigits: digits })
  if (s < 10) return unit(Math.floor(s * 10) / 10, "second", 1)
  if (s < 60) return unit(Math.floor(s), "second")
  const hours = Math.floor(s / 3600)
  const minutes = Math.floor((s % 3600) / 60)
  const seconds = Math.floor(s % 60)
  // Each unit in the format's own number function, joined as the locale joins a list of units: the same words in every
  // runtime, and in the caller's numbers all the way up (Intl.DurationFormat would use the runtime's).
  const parts = [hours && unit(hours, "hour"), minutes && unit(minutes, "minute"), seconds && unit(seconds, "second")].filter((p): p is string => Boolean(p))
  return new Intl.ListFormat(format.tag, { style: "narrow", type: "unit" }).format(parts)
}

/** The Temporal API's Instant, where the runtime has it; typed locally so the kit builds without its lib. */
type TemporalInstant = { from(text: string): unknown; compare(a: unknown, b: unknown): number }

/**
 * Orders two times as instants, not as text: an offset ("+02:00") or a fraction of a second ("12:00:00.5Z") puts a
 * time where it happened, which comparing ISO strings does not. A time that can't be read goes last in either
 * direction, and equal times return 0, so the sort keeps their order. Where `Temporal` exists it breaks ties finer
 * than a millisecond. `"asc"` (the default) puts the earliest first, `"desc"` the latest.
 *
 * @keywords sort, time, date, order
 */
export function compareInstants(a: string | undefined | null, b: string | undefined | null, direction: "asc" | "desc" = "asc"): number {
  const x = a ? Date.parse(a) : Number.NaN
  const y = b ? Date.parse(b) : Number.NaN
  const xKnown = Number.isFinite(x)
  const yKnown = Number.isFinite(y)
  if (!xKnown || !yKnown) return xKnown === yKnown ? 0 : xKnown ? -1 : 1
  let order = x - y
  if (order === 0 && a && b) {
    const temporal = (globalThis as { Temporal?: { Instant?: TemporalInstant | undefined } | undefined }).Temporal?.Instant
    if (temporal) {
      try {
        order = temporal.compare(temporal.from(a), temporal.from(b))
      } catch {
        // Text Temporal won't read (a date with no offset): the milliseconds already say they're equal.
      }
    }
  }
  const sign = Math.sign(order)
  return direction === "desc" ? -sign : sign
}
