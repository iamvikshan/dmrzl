/** Label normalization and set-equality helpers for synced issues and PRs. */

const SYNCED_LABEL = "synced"

function isSyncedLabel(label: string): boolean {
  return label.trim().toLowerCase() === SYNCED_LABEL
}

export function combineLabels(sourceLabels: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const label of sourceLabels) {
    const trimmed = label.trim()
    if (trimmed.length > 0 && !isSyncedLabel(trimmed)) unique.add(trimmed)
  }
  unique.add(SYNCED_LABEL)
  return [...unique]
}

export function areLabelsEqual(
  first: readonly string[],
  second: readonly string[],
): boolean {
  const normalize = (labels: readonly string[]): string[] =>
    [...new Set(labels.map((l) => l.trim()).filter(Boolean))]
      .map((l) => (isSyncedLabel(l) ? SYNCED_LABEL : l))
      .sort()
  const a = normalize(first)
  const b = normalize(second)
  if (a.length !== b.length) return false
  return a.every((value, idx) => value === b[idx])
}
