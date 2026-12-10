import { type DateAdapter, isoDateAdapter } from "./adapters";
import {
	type BusinessCalendar,
	type CalendarSpec,
	createBusinessCalendar,
} from "./business";
import {
	type EpochDay,
	fromEpochDay,
	isValidCivil,
	toEpochDay,
} from "./calendar";
import { PayruleError } from "./errors";
import {
	COLLECT,
	type Change,
	type CompiledSeries,
	compileSeries,
	type Exception,
	type InternalSeries,
	mergePatch,
	type Occurrence,
	type Series,
} from "./series";

export interface EngineOptions<D> {
	/** How to read and build dates. Defaults to ISO date strings. */
	adapter?: DateAdapter<D>;
	/**
	 * Business calendars by name. Series pick one with `calendar`; the one
	 * named `"default"` is used otherwise. Defaults to a Saturday–Sunday
	 * weekend without holidays.
	 */
	calendars?: Record<string, CalendarSpec<D>>;
}

/** A series to expand together with others, tagged with your own key. */
export interface KeyedSeries<K, D, P> {
	key: K;
	/** A series, or a compiled one: anything with a `between` like `CompiledSeries` has. */
	series: Series<D, P> | Pick<CompiledSeries<D, P>, "between">;
}

export interface Engine<D> {
	/** The engine's date adapter. */
	readonly adapter: DateAdapter<D>;
	/** Validates a series and prepares it for queries. Throws a `PayruleError` if invalid. */
	compile<P = Record<string, unknown>>(
		series: Series<D, P>,
	): CompiledSeries<D, P>;
	/**
	 * Occurrences of many series in `[from, to]`, merged and sorted by date (by due date with
	 * `by: "dueDate"`). With `includeCancelled`, cancelled ones come too, marked `cancelled`.
	 */
	between<K, P = Record<string, unknown>>(
		items: Iterable<KeyedSeries<K, D, P>>,
		from: D,
		to: D,
		options?: { by?: "date" | "dueDate"; includeCancelled?: boolean },
	): (Occurrence<D, P> & { key: K })[];
	/**
	 * "Only this one": a copy of `series` with an edit to the occurrence of one original date,
	 * merged into the exception that date already has. A field left out stays as it is, `null`
	 * clears it, and a `patch` is merged over the existing one. An exception left with nothing
	 * in it is removed.
	 *
	 * @example
	 * ```ts
	 * series = engine.editOccurrence(series, "2026-03-01", { patch: { paid: true } });
	 * series = engine.editOccurrence(series, "2026-04-01", { moveTo: "2026-04-03" });
	 * series = engine.editOccurrence(series, "2026-05-01", { cancelled: true });
	 * series = engine.editOccurrence(series, "2026-04-01", { moveTo: null }); // back to its date
	 * ```
	 */
	editOccurrence<P = Record<string, unknown>>(
		series: Series<D, P>,
		originalDate: D,
		edit: OccurrenceEdit<D, P>,
	): Series<D, P>;
	/**
	 * "This and following": a copy of `series` with a change from one original date on, merged
	 * into the change that date already has. A field left out stays as it is; `patch` is merged
	 * over the existing one, and `patch: null` clears it. `rule: null` pauses the series, as in
	 * a `Change`. A change left with nothing in it is removed.
	 *
	 * @example
	 * ```ts
	 * series = engine.editFollowing(series, "2026-03-01", { patch: { amount: 1100 } });
	 * series = engine.editFollowing(series, "2026-06-01", { rule: { freq: "monthly", byMonthDay: [5] } });
	 * ```
	 */
	editFollowing<P = Record<string, unknown>>(
		series: Series<D, P>,
		from: D,
		change: Omit<Change<D, P>, "from">,
	): Series<D, P>;
	/**
	 * "Cancel this and following": a copy of `series` that ends before one original date, with
	 * `until` set to the original date before it. Edits to what came before stay.
	 *
	 * @example
	 * ```ts
	 * series = engine.endBefore(series, "2026-09-01"); // the last occurrence is August's
	 * ```
	 */
	endBefore<P = Record<string, unknown>>(
		series: Series<D, P>,
		originalDate: D,
	): Series<D, P>;
}

/** An edit to one occurrence: an `Exception` without its date. */
export type OccurrenceEdit<D = string, P = Record<string, unknown>> = Omit<
	Exception<D, P>,
	"date"
>;

/**
 * `current` with the set fields of `edit` over it: `undefined` leaves a field, `null` removes
 * it (unless `null` means something for that field, as in `keepNull`), and patches merge.
 */
function merge<T extends { patch?: unknown }>(
	current: T,
	edit: Partial<T>,
	keepNull: readonly string[] = [],
): T {
	const result = { ...current } as Record<string, unknown>;
	for (const [key, value] of Object.entries(edit)) {
		if (value === undefined) continue;
		if (value === null && !keepNull.includes(key)) delete result[key];
		else if (key === "patch") result[key] = mergePatch(current.patch, value);
		else result[key] = value;
	}
	return result as T;
}

const isCompiled = <D, P>(
	series: Series<D, P> | Pick<CompiledSeries<D, P>, "between">,
): series is Pick<CompiledSeries<D, P>, "between"> =>
	typeof (series as CompiledSeries<D, P>).between === "function";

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
	const toDay = (date: D, field: string): EpochDay => {
		try {
			const { year, month, day } = adapter.toParts(date);
			if (isValidCivil(year, month, day)) return toEpochDay(year, month, day);
		} catch {
			// reported below
		}
		throw new PayruleError(`Invalid ${field}: ${String(date)}`);
	};

	const calendars = new Map<string, BusinessCalendar>();
	const specs = { default: {}, ...options.calendars };
	for (const [name, spec] of Object.entries<CalendarSpec<D>>(specs)) {
		const holidays: EpochDay[] = [];
		for (const holiday of spec.holidays ?? [])
			holidays.push(toDay(holiday, `holiday in ${name}`));
		calendars.set(
			name,
			createBusinessCalendar(spec.weekendDays ?? [6, 7], holidays),
		);
	}

	// Strings and Temporal dates are values, so one instance per day can be shared.
	const cache = new Map<EpochDay, D>();
	const writeDate = adapter.immutable
		? (day: EpochDay): D => {
				let date = cache.get(day);
				if (date === undefined) {
					if (cache.size >= 100_000) cache.clear();
					date = adapter.fromParts(fromEpochDay(day));
					cache.set(day, date);
				}
				return date;
			}
		: undefined;

	const compile = <P>(series: Series<D, P>) =>
		compileSeries(series, adapter, calendars, writeDate);

	return {
		adapter,
		compile,
		between(items, from, to, betweenOptions) {
			const lo = toDay(from, "from");
			const hi = toDay(to, "to");
			if (lo > hi) return [];
			const result: {
				day: EpochDay;
				occurrence: Occurrence<D, never> & { key: unknown };
			}[] = [];
			const byDue = betweenOptions?.by === "dueDate";
			for (const { key, series } of items) {
				const compiled = isCompiled(series) ? series : compile(series);
				const collect = (compiled as Partial<InternalSeries<D, never>>)[
					COLLECT
				];
				if (collect) {
					// Our own series: merge by epoch day without reading dates back.
					for (const { day, occurrence } of collect(
						lo,
						hi,
						byDue,
						betweenOptions?.includeCancelled ?? false,
					)) {
						result.push({
							day,
							occurrence: Object.assign(occurrence, { key }),
						});
					}
					continue;
				}
				for (const occurrence of compiled.between(from, to, betweenOptions)) {
					result.push({
						day: byDue
							? toDay(occurrence.dueDate, "dueDate")
							: toDay(occurrence.date, "date"),
						occurrence: { ...occurrence, key } as never,
					});
				}
			}
			// Stable: occurrences on the same day keep the order of `items`.
			return result
				.sort((a, b) => a.day - b.day)
				.map((r) => r.occurrence) as never;
		},

		editOccurrence(series, originalDate, edit) {
			const day = toDay(originalDate, "originalDate");
			const exceptions = [...(series.exceptions ?? [])];
			const at = exceptions.findIndex((e) => toDay(e.date, "date") === day);
			const next = merge(exceptions[at] ?? { date: originalDate }, edit);
			if (!next.cancelled) delete next.cancelled;
			if (at >= 0) exceptions.splice(at, 1);
			if (Object.keys(next).length > 1) exceptions.push(next);
			return { ...series, exceptions: byDay(exceptions, (e) => e.date) };
		},

		editFollowing(series, from, change) {
			const day = toDay(from, "from");
			const changes = [...(series.changes ?? [])];
			const at = changes.findIndex((c) => toDay(c.from, "from") === day);
			const next = merge(changes[at] ?? { from }, change, ["rule", "payment"]);
			if (at >= 0) changes.splice(at, 1);
			if (Object.keys(next).length > 1) changes.push(next);
			return { ...series, changes: byDay(changes, (c) => c.from) };
		},

		endBefore(series, originalDate) {
			const day = toDay(originalDate, "originalDate");
			const before = compile(series).previousOriginal(originalDate);
			return {
				...series,
				// Nothing before it: the series ends before it starts.
				until: before ?? adapter.fromParts(fromEpochDay(day - 1)),
			};
		},
	};

	/** Sorted by date, the order they are stored and read in. */
	function byDay<T>(items: T[], date: (item: T) => D): T[] {
		return items.sort(
			(a, b) => toDay(date(a), "date") - toDay(date(b), "date"),
		);
	}
}
