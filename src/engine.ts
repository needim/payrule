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
	type CompiledSeries,
	compileSeries,
	type InternalSeries,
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
	series: Series<D, P> | CompiledSeries<D, P>;
}

export interface Engine<D> {
	/** The engine's date adapter. */
	readonly adapter: DateAdapter<D>;
	/** Validates a series and prepares it for queries. Throws a `PayruleError` if invalid. */
	compile<P = Record<string, unknown>>(
		series: Series<D, P>,
	): CompiledSeries<D, P>;
	/** Occurrences of many series in `[from, to]`, merged and sorted by date (by due date with `by: "dueDate"`). */
	between<K, P = Record<string, unknown>>(
		items: Iterable<KeyedSeries<K, D, P>>,
		from: D,
		to: D,
		options?: { by?: "date" | "dueDate" },
	): (Occurrence<D, P> & { key: K })[];
}

const isCompiled = <D, P>(
	series: Series<D, P> | CompiledSeries<D, P>,
): series is CompiledSeries<D, P> =>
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
					for (const { day, occurrence } of collect(lo, hi, byDue)) {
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
	};
}
