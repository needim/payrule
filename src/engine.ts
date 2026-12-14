import { type DateAdapter, dayReader, isoDateAdapter } from "./adapters";
import type { Engine, EngineOptions } from "./api";
import { type EpochDay, fromEpochDay } from "./calendar";
import { bindCalendars } from "./calendars";
import { compareSeries } from "./diff";
import { planEdits } from "./plan-edits";
import { queries } from "./queries";
import type { Series } from "./records";
import { compileSeries } from "./series";
import { inspectSeries } from "./validate";

/**
 * Creates an engine bound to a date type and business calendars.
 *
 * @example
 * ```ts
 * const engine = createEngine({ calendars: { default: { holidays: ["2024-01-01"] } } });
 * const rent = engine.compile({ start: "2024-01-01", rule: { freq: "monthly" } });
 * rent.between("2024-01-01", "2024-06-30");
 * ```
 */
export function createEngine(options?: EngineOptions<string>): Engine<string>;
export function createEngine<D>(
	options: EngineOptions<D> & { adapter: DateAdapter<D> },
): Engine<D>;
export function createEngine<D>(options: EngineOptions<D> = {}): Engine<D> {
	const adapter =
		options.adapter ?? (isoDateAdapter as unknown as DateAdapter<D>);

	const toDay = dayReader(adapter);
	const dateOf = (day: EpochDay) => adapter.fromParts(fromEpochDay(day));
	// Strings and Temporal dates are values, so one instance per day can be shared.
	const cache = new Map<EpochDay, D>();
	const writeDate = adapter.immutable
		? (day: EpochDay): D => {
				let date = cache.get(day);
				if (date === undefined) {
					if (cache.size >= 100_000) cache.clear();
					date = dateOf(day);
					cache.set(day, date);
				}
				return date;
			}
		: undefined;

	const { calendars, calendar } = bindCalendars(
		options.calendars,
		toDay,
		writeDate ?? dateOf,
	);
	const compile = <P>(series: Series<D, P>) =>
		compileSeries(series, adapter, calendars, writeDate);
	const inspect = <P>(series: Series<D, P>) =>
		inspectSeries(series, adapter, calendars, () => compile(series));
	return {
		adapter,
		calendar,
		compile,
		issues: (series) => inspect(series).issues,
		validate: (series) => inspect(series).messages,
		...queries(compile, toDay, dateOf),
		diff: compareSeries(compile, toDay),
		...planEdits({
			compile,
			toDay,
			dateOf,
			iso: (date) => isoDateAdapter.fromParts(adapter.toParts(date)),
			copy: (date) => adapter.fromParts(adapter.toParts(date)),
		}),
	};
}
