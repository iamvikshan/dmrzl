/** Label normalization and set-equality helpers for synced issues and PRs. */

const SYNCED_LABEL = "synced"

export function combineLabels(sourceLabels: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const label of sourceLabels) {
    const trimmed = label.trim()
    if (trimmed.length > 0) unique.add(trimmed)
  }
  unique.add(SYNCED_LABEL)
  return [...unique]
}

export function areLabelsEqual(
  first: readonly string[],
  second: readonly string[],
): boolean {
  const a = [...new Set(first.map((l) => l.trim()).filter(Boolean))].sort()
  const b = [...new Set(second.map((l) => l.trim()).filter(Boolean))].sort()
  if (a.length !== b.length) return false
  return a.every((value, idx) => value === b[idx])
}
