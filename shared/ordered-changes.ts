export function orderedChanges<
	T extends { from: string; rule?: unknown },
>(series: { changes?: readonly T[] | null }): T[] {
	// The dated fields win a tie. Preserve input order within each kind.
	return [...(series.changes ?? [])].sort(
		(a, b) =>
			a.from.localeCompare(b.from) ||
			Number(a.rule === undefined) - Number(b.rule === undefined),
	);
}
