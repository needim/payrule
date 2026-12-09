// A live example in the docs: a series, run through the real engine, shown as the dates it
// gives. A date that moved or a due date that rolled opens the same derivation card as the
// playground's ledger, so a reader can see why without leaving the page.
import { useMemo } from "react";
import { createEngine, type Series } from "../../../src";
import { derive } from "../explain";
import { initialState, type Patch, type PlaygroundState } from "../model";
import { formatDate } from "../schedule";
import { buildRows, formatIndex, indexWidth, TR_HOLIDAYS } from "../support";
import { DateCard } from "../views";

export function Example({
	series,
	count = 6,
	weekendDays = [6, 7],
	holidays = true,
	caption,
}: {
	series: Series<string, Patch>;
	/** How many occurrences to list. */
	count?: number;
	/** ISO weekdays that aren't business days. */
	weekendDays?: number[];
	/** Turkish public holidays, as the playground uses. */
	holidays?: boolean;
	caption?: string;
}) {
	const engine = useMemo(
		() =>
			createEngine({
				calendars: {
					default: {
						weekendDays,
						holidays: holidays ? TR_HOLIDAYS.map((h) => h.date) : [],
					},
				},
			}),
		[weekendDays, holidays],
	);
	const state: PlaygroundState = { data: initialState.data, series };
	const result = useMemo(() => {
		try {
			return { rows: buildRows(state, engine.compile(series), count).rows };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
		// The series literal is recreated on every render; its JSON is the real dependency.
		// oxlint-disable-next-line react-hooks/exhaustive-deps
	}, [JSON.stringify(series), count, engine]);

	if ("error" in result)
		return <p className="example-error">Throws: {result.error}</p>;
	const width = indexWidth(result.rows);
	const explain = (row: (typeof result.rows)[number]) =>
		derive(row, state, engine, { weekendDays, useHolidays: holidays });

	return (
		<figure className="example" data-pagefind-ignore>
			<table className="example-table">
				<thead>
					<tr>
						<th scope="col">#</th>
						<th scope="col">Date</th>
						<th scope="col">Due</th>
					</tr>
				</thead>
				<tbody>
					{result.rows.map((row) => {
						const o = row.occurrence;
						if (!o)
							return (
								<tr key={row.original} className="cancelled">
									<td>{formatIndex(row.n, width, false)}</td>
									<td>
										<s>{formatDate(row.original, true)}</s>
									</td>
									<td>deleted</td>
								</tr>
							);
						return (
							<tr key={row.original}>
								<td>{formatIndex(row.n, width, false)}</td>
								<td>
									{o.date !== row.original ? (
										<DateCard
											title={`${formatIndex(row.n, width)} · ${o.moved ? "moved" : "shifted"} from ${formatDate(row.original)}`}
											explain={() => explain(row)}
											trigger={
												<span className="has-card moved" tabIndex={0}>
													{formatDate(o.date, true)}
												</span>
											}
										/>
									) : (
										formatDate(o.date, true)
									)}
								</td>
								<td>
									{o.dueDate !== o.date ? (
										<DateCard
											title={`${formatIndex(row.n, width)} · due ${formatDate(o.dueDate, true)}`}
											explain={() => explain(row)}
											trigger={
												<span className="has-card moved" tabIndex={0}>
													{formatDate(o.dueDate, true)}
												</span>
											}
										/>
									) : (
										formatDate(o.dueDate, true)
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
			<figcaption>
				{caption ?? "Computed by PayRule as this page loads."}{" "}
				{holidays
					? "Saturday and Sunday off, Turkish public holidays."
					: "Saturday and Sunday off."}{" "}
				Hover a highlighted date for how it was derived.
			</figcaption>
		</figure>
	);
}
