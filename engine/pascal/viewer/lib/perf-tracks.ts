// @ts-nocheck
// Copied from Pascal by scripts/copy-pascal.ts. Do not edit.

import { PERF_OVERLAY_ENABLED } from './gpu-perf'

export type PerfCounterBucket = {
  totalMs: number
  maxMs: number
  count: number
}

/** DevTools palette names accepted by the extensibility API. */
export type PerfTrackColor =
  | 'primary'
  | 'primary-light'
  | 'primary-dark'
  | 'secondary'
  | 'secondary-light'
  | 'secondary-dark'
  | 'tertiary'
  | 'tertiary-light'
  | 'tertiary-dark'
  | 'error'

const counters = new Map<string, PerfCounterBucket>()

// Live tap on every recorded sample, regardless of the panel's drain cadence.
// The action ledger (perf-actions.ts) subscribes for the lifetime of one edit
// action to attribute samples to it.
type PerfSampleListener = (track: string, ms: number) => void

const sampleListeners = new Set<PerfSampleListener>()

// Running totals per track, never drained: a scripted run reads them before
// and after a phase instead of racing the overlay's half-second drain.
const totals = new Map<string, { totalMs: number; count: number }>()

function record(track: string, ms: number): void {
  const total = totals.get(track)
  if (total) {
    total.totalMs += ms
    total.count += 1
  } else {
    totals.set(track, { totalMs: ms, count: 1 })
  }
  const bucket = counters.get(track)
  if (bucket) {
    bucket.totalMs += ms
    bucket.count += 1
    if (ms > bucket.maxMs) bucket.maxMs = ms
  } else {
    counters.set(track, { totalMs: ms, maxMs: ms, count: 1 })
  }
  for (const listener of sampleListeners) listener(track, ms)
}

function emitMeasure(
  track: string,
  name: string,
  start: number,
  end: number,
  color: PerfTrackColor,
  properties?: Array<[string, string]>,
): void {
  try {
    performance.measure(name, {
      start,
      end,
      detail: {
        devtools: {
          dataType: 'track-entry',
          track,
          trackGroup: 'Pascal',
          color,
          ...(properties ? { properties } : {}),
        },
      },
    })
  } catch {
    // Older browsers reject the options bag — aggregates still work.
  }
}

/**
 * Time a synchronous block and file it under `track`. The label defaults to
 * the track name; pass `name` for per-entry granularity (e.g. a node id) —
 * it only affects the DevTools lane, not the aggregate bucket.
 */
export function timeSpan<T>(
  track: string,
  fn: () => T,
  opts?: { name?: string; color?: PerfTrackColor; properties?: Array<[string, string]> },
): T {
  if (!PERF_OVERLAY_ENABLED) return fn()
  const start = performance.now()
  try {
    return fn()
  } finally {
    const end = performance.now()
    record(track, end - start)
    emitMeasure(track, opts?.name ?? track, start, end, opts?.color ?? 'primary', opts?.properties)
  }
}
