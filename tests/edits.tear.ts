// Model test (tear): random sequences of engine edits on one series. Each edit must touch
// only what it says it touches, and the edited series must stay valid and self-consistent.
// Run: npx tear test tests/edits.tear.ts --runs 300
import {
	assert,
	choice,
	expect,
	g,
	generated,
	host,
	test,
	type Host,
	type Test,
} from "@anomaly/tear/mbt";
import { createEngine, type Occurrence, type Rule, type Series } from "../src";

const engine = createEngine({
	calendars: {
		default: { holidays: ["2026-01-01", "2026-05-01", "2026-12-25"] },
	},
});
const FROM = "2026-01-01";
const TO = "2027-12-31";

type RuleSpec = {
	freq: "weekly" | "monthly" | "monthlyWd" | "yearly";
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
	| { op: "create"; rule: RuleSpec; grace: number }
	| { op: "editOccurrence"; k: number; edit: Edit }
	| { op: "editFollowing"; k: number; n: number; shift: number | null }
	| { op: "endBefore"; k: number }
	| { op: "rescheduleFrom"; k: number; rule: RuleSpec }
	| { op: "adopt" };

const toRule = (r: RuleSpec): Rule => ({
	freq: r.freq === "monthlyWd" ? "monthly" : r.freq,
	interval: r.interval,
	...(r.freq === "monthly"
		? { byMonthDay: [r.day] }
		: r.freq === "yearly"
			? { byMonth: [2], byMonthDay: [r.day] }
			: r.freq === "monthlyWd"
				? {
						byWeekday: [
							r.wd === "SA" ? "-1FR" : `1${r.wd}`,
						] as Rule["byWeekday"] & string[],
					}
				: { byWeekday: [r.wd] }),
	...(r.count === null ? {} : { count: r.count }),
	skip: r.skip,
});

const ruleGen = g.object({
	freq: g.element(["weekly", "monthly", "monthlyWd", "yearly"] as const),
	day: g.element([1, 5, 15, 28, 29, 30, 31, -1] as const),
	wd: g.element(["MO", "WE", "FR", "SA"] as const),
	interval: g.int(1, 2),
	count: g.option(g.int(1, 12)),
	skip: g.element(["omit", "backward", "forward"] as const),
});

const addDays = (iso: string, n: number) => {
	const d = new Date(iso + "T00:00:00Z");
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
};

interface App {
	series: Series | null;
}

const originals = (s: Series): string[] => {
	const out: string[] = [];
	for (const d of engine.compile(s).originals(FROM)) {
		if (d > TO || out.length > 200) break;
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

type Reply = { ok: true; facts: string[] } | { ok: false; error: string };

type Snap = { ok: boolean; problems: string[] };
const app: Host<App, Act, Reply, Snap> = host<App, Act, Reply, Snap>({
	open: () => ({ series: null }),
	act(a, act): Reply {
		const facts: string[] = [];
		const fact = (cond: boolean, text: string) => {
			if (!cond) facts.push(text);
		};
		try {
			if (act.op === "create") {
				a.series = {
					start: "2026-01-15",
					rule: toRule(act.rule),
					payment: { grace: act.grace, roll: "following" },
				};
				return { ok: true, facts };
			}
			const before = a.series as Series;
			const list = originals(before);
			if (act.op === "adopt") {
				const orphan = engine.compile(before).orphans()[0];
				if (!orphan?.after) return { ok: true, facts };
				const after = engine.moveException(before, orphan.date, orphan.after, {
					onCollision: "merge",
				});
				fact(
					!engine
						.compile(after)
						.orphans()
						.some((o) => o.date === orphan.date),
					`orphan ${orphan.date} still orphaned after moveException`,
				);
				a.series = after;
				return { ok: true, facts };
			}
			const x = list[act.k % Math.max(1, list.length)];
			if (x === undefined) return { ok: true, facts };
			let after: Series;
			if (act.op === "editOccurrence") {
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
						fact(o.date === addDays(x, e.days), `move: ${x} at ${o.date}`);
					if (e.kind === "unmove")
						fact(!o.moved, `unmove: ${x} still moved to ${o.date}`);
					if (e.kind === "cancel")
						fact(o.cancelled, `cancel: ${x} not cancelled`);
					if (e.kind === "uncancel")
						fact(!o.cancelled, `uncancel: ${x} still cancelled`);
					if (e.kind === "due")
						fact(
							o.dueDate === addDays(x, e.days),
							`due: ${x} due ${o.dueDate}`,
						);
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
				for (const d of originals(after).filter(
					(d) => d >= x && (!next || d < next),
				)) {
					const o = c.occurrence(d);
					fact(
						o?.patch?.["amount"] === act.n,
						`editFollowing ${x}: ${d} amount ${JSON.stringify(o?.patch)}`,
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
				after = engine.rescheduleFrom(before, x, toRule(act.rule));
				// It may start earlier in X's period (a new date before X), but what existed stays.
				const touched = changedOriginals(before, after).filter(
					(d) => d < x && list.includes(d),
				);
				fact(
					touched.length === 0,
					`rescheduleFrom ${x} changed earlier: ${touched.join(",")}`,
				);
				const fires =
					engine
						.compile({ start: x, rule: { ...toRule(act.rule), count: null } })
						.nextOriginal(x, {
							inclusive: true,
						}) !== null;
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
					current?.count != null &&
					before.until == null &&
					current.until == null;
				if (counted && fires && n0 <= 500 && act.rule.count === null) {
					const n1 = total(after);
					fact(
						n1 === n0,
						`rescheduleFrom ${x}: ${n0} occurrences became ${n1}`,
					);
				}
				// The occurrence itself is never lost: after the one before it, there is one.
				const prev = engine.compile(before).previousOriginal(x);
				const kept = engine
					.compile(after)
					.nextOriginal(prev ?? addDays(before.start, -1));
				fact(
					kept !== null || !fires,
					`rescheduleFrom ${x}: the occurrence is gone`,
				);
			}
			a.series = after;
			return { ok: true, facts };
		} catch (err) {
			return { ok: false, error: String((err as Error).message) };
		}
	},
	observe(a) {
		const s = a.series;
		if (!s) return { ok: true, problems: [] };
		const problems = engine.validate(s);
		if (problems.length) return { ok: false, problems };
		const c = engine.compile(s);
		// between equals walking every original and keeping those dated in the range.
		const walked: Occurrence[] = [];
		let n = 0;
		for (const d of c.originals()) {
			if (++n > 400) break;
			const o = c.occurrence(d);
			if (o && !o.cancelled && o.date >= FROM && o.date <= TO) walked.push(o);
		}
		const key = (o: Occurrence) => `${o.date}|${o.originalDate}`;
		const got = c.between(FROM, TO).map(key).sort();
		const want = walked.map(key).sort();
		if (JSON.stringify(got) !== JSON.stringify(want))
			problems.push(
				`between ${JSON.stringify(got)} != walk ${JSON.stringify(want)}`,
			);
		// next agrees with between.
		const first = c.between(FROM, TO)[0];
		const nx = c.next(addDays(FROM, -1));
		if (
			first &&
			nx &&
			nx.date <= TO &&
			key(nx) !== key(first) &&
			nx.date !== first.date
		)
			problems.push(`next ${key(nx)} != first ${key(first)}`);
		// next by due date agrees with between by due date.
		const byDue = c.between(FROM, TO, { by: "dueDate" })[0];
		const nd = c.next(addDays(FROM, -1), { by: "dueDate" });
		if (byDue && (!nd || nd.dueDate !== byDue.dueDate))
			problems.push(
				`next by due ${nd?.dueDate} != between by due ${byDue.dueDate}`,
			);
		return { ok: problems.length === 0, problems };
	},
});

// Errors an edit may legitimately raise (a rejected input), not bugs.
const EXPECTED = [
	/not an original date/,
	/before the series start/,
	/already has an exception/,
];

const model: Test<Act, { created: boolean }, { app: typeof app }> = test<
	Act,
	{ created: boolean },
	{ app: typeof app }
>({
	id: "payrule-edits",
	maxSteps: 10,
	hosts: { app },
	state: () => ({ created: false }),
	choices(w) {
		if (!w.state.created)
			return [
				generated(
					"create",
					g.object({ op: "create", rule: ruleGen, grace: g.int(0, 3) }),
				),
			];
		const k = g.int(0, 30);
		return [
			generated(
				"editOccurrence",
				g.object({
					op: "editOccurrence",
					k,
					edit: g.oneOf(
						g.object({ kind: "patch", n: g.int(1, 3) }),
						g.object({ kind: "move", days: g.int(-20, 40) }),
						g.object({ kind: "unmove" }),
						g.object({ kind: "cancel" }),
						g.object({ kind: "uncancel" }),
						g.object({ kind: "due", days: g.int(-3, 10) }),
					),
				}),
				4,
			),
			generated(
				"editFollowing",
				g.object({
					op: "editFollowing",
					k,
					n: g.int(1, 3),
					shift: g.option(g.int(-3, 3)),
				}),
			),
			generated("endBefore", g.object({ op: "endBefore", k })),
			generated(
				"rescheduleFrom",
				g.object({ op: "rescheduleFrom", k, rule: ruleGen }),
				2,
			),
			choice<Act>({ op: "adopt" }),
		];
	},
	act(w, a) {
		if (a.op === "create") w.state.created = true;
		w.hosts.app.send(a);
	},
	reply(_w, sent, reply) {
		const r = reply as Reply;
		if (!r.ok) {
			assert(
				EXPECTED.some((re) => re.test(r.error)),
				"edit-throws",
				`${JSON.stringify(sent.action)} threw: ${r.error}`,
			);
			return;
		}
		expect(r.facts.slice(0, 3), "edit-facts").toEqual([]);
	},
	check(w) {
		expect(w.snapshots.app.problems, "series-consistent").toEqual([]);
	},
});
export default model;
