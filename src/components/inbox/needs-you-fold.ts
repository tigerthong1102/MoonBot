// Adapted for StartupBot from stablyai/orca @ d0ea8932dcc60124d16507afa9c7b3b31a541d27
// src/shared/bots/needs-you-fold.ts and src/shared/list-overflow.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See public/licenses/orca.txt.
// One rule for "Show more" collapses on desktop and phone: never collapse to hide too few rows or lines.

/** How many of `total` rows show under `limit`; when fewer than `minHidden` would hide, all show. */
export function shownRowCount(total: number, limit: number, minHidden = 2): number {
  const count = Math.max(0, total)
  const cap = Math.max(0, limit)
  return count - cap < Math.max(1, minHidden) ? count : cap
}

/** A list cut to `limit` (rows `keep` picks stay past it), and how many rows its "Show N more"
 *  stands for: never 1, since that row shows instead. */
export function visibleWithOverflow<T>(
  items: readonly T[],
  limit: number,
  keep?: (item: T) => boolean
): { visible: T[]; hiddenCount: number } {
  const visible = keep
    ? items.filter((item, index) => index < limit || keep(item))
    : items.slice(0, Math.max(0, limit))
  return visible.length === items.length - 1
    ? { visible: [...items], hiddenCount: 0 }
    : { visible, hiddenCount: items.length - visible.length }
}


export const NEEDS_YOU_CAP = 5

export type NeedsYouFold<Row> = {
  /** Every row, approvals first, else in the order given. */
  ordered: Row[]
  /** Keys of the rows shown, in order. */
  visible: string[]
  /** Rows behind the footer; 0 shows no footer. */
  hidden: number
  /** More rows than the cap would hide, so a footer can fold them, open or not. */
  folds: boolean
}

export function needsYouFold<Row extends { key: string; approval: boolean }>(
  rows: readonly Row[],
  {
    expanded,
    focusedKey,
    showAll = false
  }: {
    expanded: boolean
    focusedKey: string | null
    /** Every row, with no footer: offline, the footer is off with the rest of the panel. */
    showAll?: boolean
  }
): NeedsYouFold<Row> {
  const approvals = rows.filter((row) => row.approval)
  const ordered = [...approvals, ...rows.filter((row) => !row.approval)]
  const shown = Math.max(NEEDS_YOU_CAP, approvals.length)
  const folds = !showAll && shownRowCount(ordered.length, shown) < ordered.length
  // A row holding keyboard focus stays, so a row sorting above it never hides the control in use.
  const page = visibleWithOverflow(
    ordered,
    folds && !expanded ? shown : ordered.length,
    (row) => row.key === focusedKey
  )
  return { ordered, visible: page.visible.map((row) => row.key), hidden: page.hiddenCount, folds }
}
