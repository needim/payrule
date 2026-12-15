import {
	adapterRange,
	type DateAdapter,
	type ReadDay,
	skippedLocalDay,
} from "./adapters";
import type { Engine, KeyedReminderSeries, KeyedSeries } from "./api";
import { checkReminderOptions, type ReminderOptions } from "./business";
import type { EpochDay } from "./calendar";
import { copyFields, type Series } from "./records";
import {
	checkCount,
	MAX_SEARCH_DAYS,
	probeWriter,
	probing,
	searchRows,
} from "./search";
import {
	DAYS,
	type CompiledSeries,
	type InternalSeries,
	type Occurrence,
	type Reminder,
} from "./series";

const isCompiled = <D, P>(
	series: Series<D, P> | Pick<CompiledSeries<D, P>, "between">,
): series is Pick<CompiledSeries<D, P>, "between"> =>
	typeof (series as CompiledSeries<D, P>).between === "function";

type Range = { by?: "date" | "dueDate"; includeCancelled?: boolean };

export function queries<D>(
	compile: Engine<D>["compile"],
	toDay: ReadDay<D>,
	dateOf: (day: EpochDay) => D,
	adapter: DateAdapter<D>,
): Pick<Engine<D>, "between" | "remindersBetween" | "upcoming"> {
	const prepare = <K, P>(items: Iterable<KeyedSeries<K, D, P>>) =>
		Array.from(items, ({ key, series }) => {
			const plan = isCompiled(series) ? series : compile(series);
			const internal = (plan as Partial<InternalSeries<D, P>>)[DAYS];
			// Spreading a compiled series copies its symbol even when the caller
			// replaces between to filter the payments that should be visible.
			const days =
				internal && internal.between === plan.between
					? internal.view(adapter, dateOf)[DAYS]
					: undefined;
			return { key, series: plan, days };
		});

	return {
		between(items, from, to, options) {
			const lo = toDay(from, "from");
			const hi = toDay(to, "to");
			return lo > hi ? [] : gather(prepare(items), lo, hi, options);
		},
		remindersBetween<K, P>(
			items: Iterable<KeyedReminderSeries<K, D, P>>,
			from: D,
			to: D,
			options: ReminderOptions = { before: [0] },
		) {
			if (toDay(from, "from") > toDay(to, "to")) return [];
			const found: { day: EpochDay; key: K; reminder: Reminder<D, P> }[] = [];
			for (const { key, series, reminders } of items) {
				const settings = reminders ?? options;
				// An explicitly disabled reminder still needs valid settings.
				if (settings?.before?.length === 0) {
					checkReminderOptions(settings);
					continue;
				}
				const compiled = isCompiled(series) ? series : compile(series);
				const internal = (compiled as Partial<InternalSeries<D, P>>)[DAYS];
				const plan =
					internal && internal.reminders === compiled.reminders
						? internal.view(adapter, dateOf)
						: compiled;
				const schedule = plan.reminders(settings);
				for (const reminder of schedule.between(from, to))
					found.push({
						day: toDay(reminder.reminderDate, "reminderDate"),
						key,
						reminder,
					});
			}
			found.sort((a, b) => a.day - b.day);
			return found.map(({ key, reminder }) => ({ ...reminder, key }));
		},

		upcoming(items, from, count, options) {
			const first = toDay(from, "from");
			checkCount(count);
			if (!count) return [];
			const list = prepare(items);
			let end = -Infinity;
			for (const { days } of list)
				end = Math.max(end, days?.searchTo ?? Infinity);
			return searchRows(
				first,
				count,
				Math.min(end, first + MAX_SEARCH_DAYS),
				// A caller-supplied between can hide a year-limited calendar.
				list.some(({ days }) => days?.searchByYear ?? true),
				"forward",
				(lo, hi, remaining) => gather(list, lo, hi, options, remaining),
			);
		},
	};

	/**
	 * The occurrences of compiled series with their match day in `[lo, hi]`, merged in order.
	 * The engine's own series are read by epoch day, so no date is made for the range's ends;
	 * another `between` is asked with dates.
	 */
	function gather<K, P>(
		list: readonly {
			key: K;
			series: Pick<CompiledSeries<D, P>, "between">;
			days: InternalSeries<D, P>[typeof DAYS] | undefined;
		}[],
		lo: EpochDay,
		hi: EpochDay,
		options?: Range,
		limit = Number.POSITIVE_INFINITY,
	): (Occurrence<D, P> & { key: K })[] {
		const result: {
			day: EpochDay;
			build: () => Occurrence<D, P>;
			key: K;
		}[] = [];
		const byDue = options?.by === "dueDate";
		// An application's filter can forward upcoming's tentative window
		// through engine.between. Let the series handle the probe so holiday
		// lookups and date conversion can still narrow to the needed rows.
		const forwarded = limit === Infinity && options && probing.has(options);
		let onFirstDay = 0;
		const add = (day: EpochDay, build: () => Occurrence<D, P>, key: K) => {
			if (day === lo) onFirstDay++;
			result.push({ day, build, key });
		};
		for (const { key, series, days } of list) {
			// Ties follow entry order. Later entries cannot displace payments
			// already selected on the earliest day of this window.
			const remaining = limit - onFirstDay;
			if (remaining <= 0) break;
			if (days && !forwarded) {
				const collect = limit === Infinity ? days.collect : days.navigate;
				for (const hit of collect(
					lo,
					hi,
					byDue,
					options?.includeCancelled ?? false,
					remaining,
				))
					add(hit.day, () => days.build(hit), key);
			} else {
				// Upcoming searches use synthetic windows. A foreign implementation
				// needs dates it can read even at the adapter's upper limit.
				const { max } = adapterRange(adapter);
				if (lo > max) continue;
				// Widen a skipped local edge so a real payment on that day is
				// still checked. Discard any overlap with the adjacent window.
				const first = skippedLocalDay(adapter, lo) ? lo - 1 : lo;
				const last = skippedLocalDay(adapter, hi) ? hi + 1 : Math.min(hi, max);
				const probe = limit !== Infinity && lo !== hi;
				const write = probe ? probeWriter(dateOf) : dateOf;
				// Once narrowed to a single day, a custom adapter can still
				// have a gap such as a weekend. Ask across it, preserving errors
				// from the actual payments and from the caller's filter.
				const edge = (day: EpochDay, direction: number) => {
					try {
						return write(day);
					} catch (error) {
						if (limit === Infinity || probe) throw error;
						// Stop within a week so a hard range limit still fails.
						for (let i = 1; i < 7; i++) {
							try {
								return write(day + direction * i);
							} catch {
								// Try the next day on this side.
							}
						}
						throw error;
					}
				};
				const from = edge(first, -1);
				const to = edge(last, 1);
				const read = () => {
					if (!probe) return (days ?? series).between(from, to, options);
					const range = copyFields(options ?? {}, ["by", "includeCancelled"]);
					probing.add(range);
					try {
						return series.between(from, to, range);
					} finally {
						probing.delete(range);
					}
				};
				for (const o of read()) {
					const day = byDue
						? toDay(o.dueDate, "dueDate")
						: toDay(o.date, "date");
					if (day >= lo && day <= hi) add(day, () => o, key);
				}
			}
		}
		result.sort((a, b) => a.day - b.day);
		if (result.length > limit) result.length = limit;
		return result.map((r) => ({ ...r.build(), key: r.key }));
	}
}
