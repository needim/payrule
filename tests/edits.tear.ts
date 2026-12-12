// Model test (tear): random sequences of engine edits on one series. Each edit must touch
// only what it says it touches, and the edited series must stay valid and self-consistent.
// Run: pnpm test:tear
import {
	assert,
	choice,
	expect,
	g,
	generated,
	type Choice,
} from "@anomaly/tear/mbt";
import { addDays } from "./monthly";
import { model, type Model } from "./model";
import { createEngine, type Occurrence, type Rule, type Series } from "../src";

const engine = createEngine({
	calendars: {
		default: { holidays: ["2026-01-01", "2026-05-01", "2026-12-25"] },
	},
});
const FROM = "2026-01-01";
const TO = "2027-12-31";

type RuleSpec = {
	freq: "weekly" | "monthly" | "monthlyStart" | "monthlyWd" | "yearly";
	day: number;
	wd: "MO" | "WE" | "FR" | "SA";
	interval: number;
	count: number | null;
	skip: "omit" | "backward" | "forward";
};
type Edit =
	| { kind: "patch"; n: number }
	| { kind: "move"; days: number }
	| { kind: "unmove" }
	| { kind: "cancel" }
	| { kind: "uncancel" }
	| { kind: "due"; days: number };

type Act =
	| { op: "create"; start: string; rule: RuleSpec; grace: number }
	| { op: "editOccurrence"; date: string; edit: Edit }
	| { op: "editFollowing"; date: string; n: number; shift: number | null }
	| { op: "anchor"; date: string; days: number }
	| { op: "rule"; date: string; rule: RuleSpec; amount: number }
	| { op: "endBefore"; date: string }
	| {
			op: "rescheduleFrom";
			date: string;
			rule: RuleSpec;
			amount: number | null;
	  }
	| { op: "pause"; date: string }
	| { op: "resume"; date: string; count: number }
	| { op: "adopt"; date: string; target: string };

function toRule(r: RuleSpec): Rule {
	const common = {
		interval: r.interval,
		skip: r.skip,
		...(r.count === null ? {} : { count: r.count }),
	};
	switch (r.freq) {
		case "monthlyStart":
			return { ...common, freq: "monthly" };
		case "monthly":
			return { ...common, freq: r.freq, byMonthDay: [r.day] };
		case "yearly":
			return { ...common, freq: r.freq, byMonth: [2], byMonthDay: [r.day] };
		case "weekly":
			return { ...common, freq: r.freq, byWeekday: [r.wd] };
		case "monthlyWd":
			return {
				...common,
				freq: "monthly",
				byWeekday: [r.wd === "SA" ? "-1FR" : `1${r.wd}`],
			};
	}
}

const ruleFields = {
	day: g.element([1, 5, 15, 28, 29, 30, 31, -1]),
	wd: g.element(["MO", "WE", "FR", "SA"]),
	interval: g.int(1, 2),
	count: g.option(g.int(1, 12)),
	skip: g.element(["omit", "backward", "forward"]),
};
const regular = g.object({
	...ruleFields,
	freq: g.element(["weekly", "monthly", "monthlyStart", "monthlyWd"]),
});
const yearly = { ...ruleFields, freq: "yearly" } as const;
const ruleGen = g.oneOf(regular, g.object(yearly));
// Give each trial a payment inside the two-year window, even from late February.
const firstRule = g.oneOf(
	regular,
	g.object({ ...yearly, interval: 1, day: g.element([1, 5, 15, 28, -1]) }),
);
// Check count preservation only with replacements that can keep firing after
// ANY later anchor. An odd-year phase can never reach a biennial Feb 29.
// Test such empty schedules separately, with explicit expected results.
const replacementRule = g.oneOf(
	regular,
	g.object({ ...yearly, day: g.element([1, 5, 15, 28, -1]) }),
	g.object({ ...yearly, day: 29, interval: 1 }),
	g.object({ ...yearly, skip: g.element(["backward", "forward"]) }),
);

interface App {
	series: Series | null;
	paused?: string;
}

const originals = (s: Series): string[] => {
	const out: string[] = [];
	for (const d of engine.compile(s).originals(FROM)) {
		if (d > TO) break;
		out.push(d);
	}
	return out;
};
const byOriginal = (s: Series) => {
	const c = engine.compile(s);
	return new Map(originals(s).map((d) => [d, JSON.stringify(c.occurrence(d))]));
};
/** Original dates whose occurrence differs between two versions (by original date). */
const changedOriginals = (a: Series, b: Series): string[] => {
	const x = byOriginal(a);
	const y = byOriginal(b);
	const out: string[] = [];
	for (const d of new Set([...x.keys(), ...y.keys()]))
		if (x.get(d) !== y.get(d)) out.push(d);
	return out.sort();
};

const edits: Model<App, Act> = model<App, Act>({
	id: "payrule-edits",
	maxSteps: 18,
	open: () => ({ series: null }),
	choices({ series, paused }) {
		if (paused)
			return [
				generated(
					"resume",
					g.object({ op: "resume", date: paused, count: g.int(1, 12) }),
				),
			];
		const dates = series ? originals(series) : [];
		if (!series || !dates.length)
			return [
				generated(
					"create",
					g.object({
						op: "create",
						start: g.element(["2026-01-15", "2026-01-31", "2026-02-28"]),
						rule: firstRule,
						grace: g.int(0, 3),
					}),
				),
			];
		const date = g.element(dates);
		const choices: Choice<Act>[] = [
			generated(
				"editOccurrence",
				g.object({
					op: "editOccurrence",
					date,
					edit: g.oneOf(
						g.object({ kind: "patch", n: g.int(1, 3) }),
						g.object({
							kind: "move",
							days: g.oneOf(g.int(-20, -1), g.int(1, 40)),
						}),
						g.object({ kind: "due", days: g.int(-3, 10) }),
					),
				}),
				4,
			),
			generated(
				"editFollowing",
				g.object({
					op: "editFollowing",
					date,
					n: g.int(1, 3),
					shift: g.option(g.int(-3, 3)),
				}),
			),
			generated(
				"anchor",
				g.object({ op: "anchor", date, days: g.int(-28, 14) }),
			),
			generated(
				"rule",
				g.object({ op: "rule", date, rule: ruleGen, amount: g.int(1, 3) }),
			),

			generated("endBefore", g.object({ op: "endBefore", date })),
			generated(
				"rescheduleFrom",
				g.object({
					op: "rescheduleFrom",
					date,
					rule: replacementRule,
					amount: g.option(g.int(1, 3)),
				}),
				2,
			),
		];
		// Once paused at X, X is no longer an original. A different payment
		// moved or shifted to X would make a same-day resume ambiguous.
		const compiled = engine.compile(series);
		const occupied = new Set(
			compiled
				.between(FROM, TO, { includeCancelled: true })
				.filter((o) => o.originalDate !== o.date)
				.map((o) => o.date),
		);
		const resumable = dates.filter((d) => !occupied.has(d));
		if (resumable.length)
			choices.push(
				generated(
					"pause",
					g.object({ op: "pause", date: g.element(resumable) }),
				),
			);
		const cancelled = new Set(
			series.exceptions?.filter((e) => e.cancelled).map((e) => e.date),
		);
		const moved = new Set(
			series.exceptions?.filter((e) => e.moveTo).map((e) => e.date),
		);
		for (const kind of ["cancel", "uncancel", "unmove"] as const) {
			const eligible = dates.filter((d) =>
				kind === "unmove"
					? moved.has(d)
					: cancelled.has(d) === (kind === "uncancel"),
			);
			if (eligible.length)
				choices.push(
					generated(
						kind,
						g.object({
							op: "editOccurrence",
							date: g.element(eligible),
							edit: { kind },
						}),
					),
				);
		}
		for (const orphan of compiled.orphans()) {
			const target = orphan.after ?? orphan.before;
			if (target)
				choices.push(choice({ op: "adopt", date: orphan.date, target }));
		}
		return choices;
	},
	act(a, act) {
		const fact = (cond: boolean, text: string) =>
			assert(cond, "edit-facts", text);
		if (act.op === "create") {
			a.series = {
				start: act.start,
				rule: toRule(act.rule),
				payment: { grace: act.grace, roll: "following" },
			};
			fact(originals(a.series).length > 0, "new series has no edit target");
			return;
		}
		const before = a.series;
		if (!before) throw new Error("Expected a series before an edit");
		const list = originals(before);
		if (act.op === "adopt") {
			const after = engine.moveException(before, act.date, act.target, {
				onCollision: "merge",
			});
			fact(
				!engine
					.compile(after)
					.orphans()
					.some((o) => o.date === act.date),
				"adopted exception still orphaned",
			);
			a.series = after;
			return;
		}
		const x = act.date;
		if (act.op !== "resume" && !list.includes(x))
			throw new Error("Missing edit target " + x);
		let after: Series;
		if (act.op === "pause" || act.op === "resume") {
			if (act.op === "pause") a.paused = x;
			else {
				if (a.paused !== x) throw new Error("Missing pause");
				delete a.paused;
			}
			after = engine.editFollowing(before, x, {
				rule: act.op === "pause" ? null : { freq: "weekly", count: act.count },
			});
			fact(
				engine.compile(after).isOriginal(x) === (act.op === "resume"),
				"incorrect pause or resume at " + x,
			);
			fact(
				!changedOriginals(before, after).some((d) => d < x),
				"pause or resume changed an earlier payment",
			);
		} else if (act.op === "editOccurrence") {
			const e = act.edit;
			const edit =
				e.kind === "patch"
					? { patch: { n: e.n } }
					: e.kind === "move"
						? { moveTo: addDays(x, e.days) }
						: e.kind === "unmove"
							? { moveTo: null }
							: e.kind === "cancel"
								? { cancelled: true }
								: e.kind === "uncancel"
									? { cancelled: null }
									: { dueDate: addDays(x, e.days) };
			after = engine.editOccurrence(before, x, edit);
			const o = engine.compile(after).occurrence(x);
			fact(o !== null, `occurrence ${x} gone after editOccurrence`);
			if (o) {
				if (e.kind === "patch")
					fact(
						o.patch?.["n"] === e.n,
						`patch not applied on ${x}: ${JSON.stringify(o.patch)}`,
					);
				if (e.kind === "move")
					fact(
						o.moved && o.date === addDays(x, e.days),
						`move: ${x} at ${o.date}`,
					);
				if (e.kind === "unmove")
					fact(!o.moved, `unmove: ${x} still moved to ${o.date}`);
				if (e.kind === "cancel")
					fact(o.cancelled, `cancel: ${x} not cancelled`);
				if (e.kind === "uncancel")
					fact(!o.cancelled, `uncancel: ${x} still cancelled`);
				if (e.kind === "due")
					fact(o.dueDate === addDays(x, e.days), `due: ${x} due ${o.dueDate}`);
			}
			const touched = changedOriginals(before, after).filter((d) => d !== x);
			fact(
				touched.length === 0,
				`editOccurrence ${x} changed others: ${touched.join(",")}`,
			);
		} else if (act.op === "editFollowing") {
			after = engine.editFollowing(before, x, {
				patch: { amount: act.n },
				...(act.shift === null ? {} : { shift: act.shift }),
			});
			const c = engine.compile(after);
			const touched = changedOriginals(before, after).filter((d) => d < x);
			fact(
				touched.length === 0,
				`editFollowing ${x} changed earlier: ${touched.join(",")}`,
			);
			// Up to the next change, which applies over this one.
			const next = (before.changes ?? [])
				.map((c) => c.from)
				.filter((f) => f > x)
				.sort()[0];
			for (const d of list.filter((d) => d >= x && (!next || d < next))) {
				const o = c.occurrence(d);
				if (act.shift !== null) {
					const move = before.exceptions?.find((e) => e.date === d)?.moveTo;
					const expected = move ?? addDays(d, act.shift);
					fact(
						o?.date === expected,
						`shift: ${d} expected ${expected}, got ${o?.date}`,
					);
				}
				fact(
					o?.patch?.["amount"] === act.n,
					`editFollowing ${x}: ${d} amount ${JSON.stringify(o?.patch)}`,
				);
			}
		} else if (act.op === "anchor" || act.op === "rule") {
			const change =
				act.op === "anchor"
					? { start: addDays(x, act.days) }
					: { rule: toRule(act.rule), patch: { amount: act.amount } };
			after = engine.editFollowing(before, x, change);
			const earlier = changedOriginals(before, after).filter((d) => d < x);
			fact(
				!earlier.length,
				`${act.op} at ${x} changed earlier: ${earlier.join(",")}`,
			);
			const rows = after.changes?.filter((c) => c.from === x) ?? [];
			if (act.op === "anchor") {
				fact(
					rows.some((c) => c.rule === undefined && c.start === change.start),
					`missing anchor at ${x}`,
				);
			} else {
				fact(
					rows.some((c) => c.rule && c.patch?.["amount"] === act.amount),
					`missing rule terms at ${x}`,
				);
				fact(
					!rows.some(
						(c) =>
							c.rule === undefined &&
							(c.start != null || c.patch?.["amount"] !== undefined),
					),
					`shadowed rule at ${x}`,
				);
			}
		} else if (act.op === "endBefore") {
			after = engine.endBefore(before, x);
			const rest = originals(after).filter((d) => d >= x);
			fact(rest.length === 0, `endBefore ${x} left ${rest.join(",")}`);
			const touched = changedOriginals(before, after).filter((d) => d < x);
			fact(
				touched.length === 0,
				`endBefore ${x} changed earlier: ${touched.join(",")}`,
			);
		} else {
			const terms =
				act.amount === null
					? undefined
					: {
							patch: { amount: act.amount },
							shift: 0,
							payment: { grace: 2 },
						};
			after = engine.rescheduleFrom(before, x, toRule(act.rule), terms);
			if (terms) {
				const replacement = after.changes
					?.filter((c) => c.rule && c.from <= x)
					.at(-1);
				fact(
					replacement?.patch?.["amount"] === act.amount &&
						replacement?.shift === 0 &&
						replacement.payment?.grace === 2,
					`missing replacement terms for ${x}`,
				);
				const overrides = after.changes?.some(
					(c) =>
						(c.from === x || c.from === replacement?.from) &&
						c.rule === undefined &&
						(c.start != null ||
							c.shift != null ||
							c.payment !== undefined ||
							c.patch?.["amount"] !== undefined),
				);
				fact(!overrides, `shadowed replacement for ${x}`);
			}
			// It may start earlier in X's period (a new date before X), but what existed stays.
			const touched = changedOriginals(before, after).filter(
				(d) => d < x && list.includes(d),
			);
			fact(
				touched.length === 0,
				`rescheduleFrom ${x} changed earlier: ${touched.join(",")}`,
			);
			// A counted schedule keeps its count when the new rule sets none.
			const total = (s: Series) => {
				let n = 0;
				for (const _ of engine.compile(s).originals()) if (++n > 500) break;
				return n;
			};
			const n0 = total(before);
			// The promise covers a counted rule (the one in effect at X), no end of the series.
			let current = before.rule ?? null;
			for (const c of before.changes ?? [])
				if (c.rule !== undefined && c.from <= x) current = c.rule;
			const counted =
				current?.count != null && before.until == null && current.until == null;
			if (counted && n0 <= 500 && act.rule.count === null) {
				const n1 = total(after);
				fact(n1 === n0, `rescheduleFrom ${x}: ${n0} occurrences became ${n1}`);
			}
			// The occurrence itself is never lost: after the one before it, there is one.
			const prev = engine.compile(before).previousOriginal(x);
			const kept = engine
				.compile(after)
				.nextOriginal(prev ?? addDays(before.start, -1));
			fact(kept !== null, `rescheduleFrom ${x}: the occurrence is gone`);
		}
		a.series = after;
	},
	check(a) {
		const s = a.series;
		if (!s) return;
		const problems = engine.validate(s);
		expect(problems, "valid-series").toEqual([]);
		const keys = (s.changes ?? []).map(
			(row) => row.from + (row.rule === undefined ? "/date" : "/schedule"),
		);
		expect(new Set(keys).size, "change-keys").toEqual(keys.length);
		const c = engine.compile(s);
		// Even the largest backwards move (-20 days) cannot bring a later
		// original into this window. A carried override can come from farther
		// away, so walk through all dates with stored exceptions too.
		const walkThrough = (s.exceptions ?? []).reduce(
			(end, e) => (e.date > end ? e.date : end),
			addDays(TO, 20),
		);
		const walked: Occurrence[] = [];
		for (const d of c.originals()) {
			if (d > walkThrough) break;
			const o = c.occurrence(d);
			if (!o) problems.push(`missing original ${d}`);
			else if (!o.cancelled) walked.push(o);
		}
		for (const by of ["date", "dueDate"] as const) {
			const key = (o: Occurrence) => `${o[by]}|${o.originalDate}`;
			const want = walked
				.filter((o) => o[by] >= FROM && o[by] <= TO)
				.map(key)
				.sort();
			const got = c.between(FROM, TO, { by }).map(key);
			if (JSON.stringify(got) !== JSON.stringify(want))
				problems.push(
					`between by ${by} ${JSON.stringify(got)} != walk ${JSON.stringify(want)}`,
				);
			const next = c.next(FROM, { by, inclusive: true });
			const previous = c.previous(TO, { by, inclusive: true });
			const first = next && next[by] <= TO ? key(next) : undefined;
			const last = previous && previous[by] >= FROM ? key(previous) : undefined;
			if (first !== want[0])
				problems.push(`next by ${by}: ${first} != ${want[0]}`);
			if (last !== want.at(-1))
				problems.push(`previous by ${by}: ${last} != ${want.at(-1)}`);
		}
		expect(problems, "series-consistent").toEqual([]);
	},
});
export default edits;
