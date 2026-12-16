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
	probeRange,
	probeWriter,
	probing,
	searchRows,
	writeBoundary,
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
	// Spreading a compiled series copies its symbol even when the caller
	// replaces a query. Only use the internal dates for the original method.
	const dayView = <P>(
		plan: Partial<InternalSeries<D, P>>,
		method: "between" | "reminders",
	) => {
		const internal = plan[DAYS];
		return internal && internal[method] === plan[method]
			? internal.view(adapter, dateOf)[DAYS]
			: undefined;
	};
	const prepare = <K, P>(items: Iterable<KeyedSeries<K, D, P>>) =>
		Array.from(items, ({ key, series }) => {
			const plan = isCompiled(series) ? series : compile(series);
			return { key, series: plan, days: dayView(plan, "between") };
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
			const lo = toDay(from, "from");
			const hi = toDay(to, "to");
			if (lo > hi) return [];
			const found: { day: EpochDay; key: K; reminder: Reminder<D, P> }[] = [];
			for (const { key, series, reminders } of items) {
				const settings = reminders ?? options;
				// An explicitly disabled reminder still needs valid settings.
				if (settings?.before?.length === 0) {
					checkReminderOptions(settings);
					continue;
				}
				const compiled = isCompiled(series) ? series : compile(series);
				const days = dayView(compiled, "reminders");
				const add = (day: EpochDay, reminder: Reminder<D, P>) => {
					found.push({ day, key, reminder });
				};
				if (days) {
					const query = days.reminderQuery(settings);
					query(lo, hi, add);
				} else {
					for (const reminder of compiled.reminders(settings).between(from, to))
						add(toDay(reminder.reminderDate, "reminderDate"), reminder);
				}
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
		const forwarded = limit === Infinity && probing(lo, hi, options);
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
				for (const hit of collect(lo, hi, {
					kind: "range",
					byDue,
					includeCancelled: options?.includeCancelled ?? false,
					limit: remaining,
				}))
					add(hit.day, () => days.build(hit), key);
			} else {
				for (const o of readBetween(days ?? series)) {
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

		// A caller-supplied between (or a forwarded filter) needs actual dates.
		// Widen skipped local days and discard any overlap when merging the rows.
		function readBetween(plan: Pick<CompiledSeries<D, P>, "between">) {
			const { max } = adapterRange(adapter);
			if (lo > max) return [];
			const first = skippedLocalDay(adapter, lo) ? lo - 1 : lo;
			const last = skippedLocalDay(adapter, hi) ? hi + 1 : Math.min(hi, max);
			if (limit === Infinity)
				return plan.between(dateOf(first), dateOf(last), options);

			// A single day can fall in a gap in a custom adapter. Cross it
			// without swallowing errors from the payments or filter itself.
			if (lo === hi)
				return plan.between(
					writeBoundary(dateOf, first, -1).date,
					writeBoundary(dateOf, last, 1).date,
					options,
				);
			// Only tentative multi-day searches may narrow the window and retry.
			const write = probeWriter(dateOf);
			const from = write(first);
			const to = write(last);
			const range = copyFields(options ?? {}, ["by", "includeCancelled"]);
			return probeRange(first, last, range, () =>
				plan.between(from, to, range),
			);
		}
	}
}
