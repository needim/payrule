import {
	type DateAdapter,
	dayReader,
	isoDateAdapter,
	skippedLocalDay,
} from "./adapters";
import type { Engine, EngineOptions } from "./api";
import { type EpochDay, fromEpochDay, MAX_CIVIL_YEAR } from "./calendar";
import { PayruleError } from "./errors";
import { bindCalendars } from "./calendars";
import { compareSeries } from "./diff";
import { planEdits } from "./plan-edits";
import { queries } from "./queries";
import type { Series } from "./records";
import { compileSeries } from "./series";
import { compileTimeline } from "./timeline";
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
	const dateOf = (day: EpochDay) => {
		const parts = fromEpochDay(day);
		if (Math.abs(parts.year) > MAX_CIVIL_YEAR)
			throw new PayruleError(`Civil year out of range: ${parts.year}`);
		return adapter.fromParts(parts);
	};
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

	const { calendars, calendar, runQuery } = bindCalendars(
		options.calendars,
		toDay,
		writeDate ?? dateOf,
	);
	const compile = <P>(series: Series<D, P>) =>
		compileSeries(series, adapter, calendars, writeDate ?? dateOf);
	// A range or an edit can select originals without knowing the plan's
	// total size. Never expose this partial count to callers of compile().
	const select = <P>(
		series: Series<D, P>,
		retained?: ReadonlyMap<EpochDay, number>,
	) =>
		compileSeries(
			series,
			adapter,
			calendars,
			writeDate ?? dateOf,
			(from) => !retained?.has(from),
		);
	const inspect = <P>(series: Series<D, P>) =>
		inspectSeries(series, adapter, calendars, () => compile(series));
	const keyed = queries(select, toDay, dateOf, adapter);
	const diff = compareSeries(select, toDay);
	return {
		adapter,
		calendar,
		compile,
		issues: (series) => inspect(series).issues,
		validate: (series) => inspect(series).messages,
		between: (...args) => runQuery(() => keyed.between(...args)),
		upcoming: (...args) => runQuery(() => keyed.upcoming(...args)),
		remindersBetween: (...args) =>
			runQuery(() => keyed.remindersBetween(...args)),
		diff: (...args) => runQuery(() => diff(...args)),
		...planEdits({
			compile,
			probe: (series) => compileTimeline(series, calendars, (day) => day),
			select,
			toDay,
			dateOf,
			immutableDates: adapter.immutable === true,
			skipped: (day) => skippedLocalDay(adapter, day),
			iso: (date) => isoDateAdapter.fromParts(adapter.toParts(date)),
		}),
	};
}
