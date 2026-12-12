// Timings for the Design and trade-offs page: `pnpm bench` builds, then runs each case in
// rounds against dist/ and prints the median time per call. Every result is consumed, so the
// JIT can't drop the work; a warm-up round runs first. The numbers are for a rough order of
// magnitude on one machine, not a comparison between machines.
import type { Series } from "../src";

// The build, loaded by path so type-checking doesn't need dist/ to exist.
const { createEngine } = (await import(
	new URL("../dist/index.js", import.meta.url).href
)) as typeof import("../src");

const engine = createEngine({
	calendars: { default: { weekendDays: [6, 7] } },
});

let sink = 0;
const consume = (value: unknown) => {
	sink += Array.isArray(value) ? value.length : value ? 1 : 0;
};

/** Median microseconds per call over `rounds` rounds of a time budget each. */
function measure(fn: () => unknown, rounds = 15, budgetMs = 60): number {
	const perCall: number[] = [];
	for (let round = -1; round < rounds; round++) {
		let calls = 0;
		const start = performance.now();
		let now = start;
		while (now - start < budgetMs) {
			consume(fn());
			calls++;
			now = performance.now();
		}
		if (round >= 0) perCall.push(((now - start) * 1000) / calls);
	}
	perCall.sort((a, b) => a - b);
	return perCall[Math.floor(perCall.length / 2)] ?? Number.NaN;
}

function report(label: string, fn: () => unknown, rounds?: number) {
	const us = measure(fn, rounds ?? 15, rounds ? 300 : 60);
	const time =
		us >= 1000 ? `${(us / 1000).toFixed(1)} ms` : `${us.toFixed(1)} µs`;
	console.log(`${time.padStart(10)}  ${label}`);
}

console.log(`Node ${process.version}, ${process.platform} ${process.arch}\n`);

const salary: Series = {
	start: "1990-01-01",
	rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
	payment: { roll: "following" },
};
// Measure the small case before the large fixtures affect allocation costs.
report("Compile a simple series", () => engine.compile(salary));

const old = engine.compile(salary);
const daily = engine.compile({ start: "1990-01-01", rule: { freq: "daily" } });
const invoices = engine.compile({
	start: "1990-01-01",
	rule: { freq: "daily" },
	payment: { grace: 90, graceUnit: "businessDays" },
});
const dated = engine.compile({
	start: "1990-01-01",
	rule: { freq: "daily" },
	changes: Array.from({ length: 10_000 }, (_, i) => ({
		from: new Date(Date.UTC(1990, 0, i + 1)).toISOString().slice(0, 10),
		shift: 1,
	})),
});
const history: Series = { start: "1926-01-01", rule: { freq: "daily" } };
const weekly = engine.editFollowing(history, "2026-01-01", {
	rule: { freq: "weekly" },
});
const installments = [
	...engine
		.compile({
			start: "1990-01-01",
			rule: { freq: "daily", count: 4_000 },
		})
		.originals(),
];
const alternate = engine.compile<{ amount?: number; paid?: boolean }>({
	start: "1990-01-01",
	rule: { freq: "daily", interval: 2, count: 2_000 },
	changes: installments
		.filter((_, i) => i % 2 === 0)
		.map((from, i) => ({ from, patch: { amount: i + 1 } })),
	exceptions: installments
		.filter((_, i) => i % 2 === 1)
		.map((date) => ({ date, patch: { paid: true } })),
});
const streams = Array.from({ length: 100 }, (_, key) => ({
	key,
	series: engine.compile({ start: "1990-01-01", rule: { freq: "daily" } }),
}));

// 36 years of monthly edits (one per occurrence) and a change every year.
const heavy: Series = {
	...salary,
	exceptions: old
		.between("1990-01-01", "2025-12-31")
		.map((o, k) => ({ date: o.originalDate, patch: { amount: k } })),
	changes: Array.from({ length: 35 }, (_, k) => ({
		from: `${1991 + k}-01-01`,
		patch: { amount: 1991 + k },
	})),
};
const heavyCompiled = engine.compile(heavy);

const cases: [string, () => unknown, number?][] = [
	[
		"One month of a monthly series started in 1990",
		() => old.between("2026-03-01", "2026-03-31"),
	],
	[
		"The same month in the year 2500",
		() => old.between("2500-03-01", "2500-03-31"),
	],
	["next() from a date in 2026", () => old.next("2026-12-09")],
	["One payment among 10,000 changes", () => dated.occurrence("1990-03-01")],
	[
		"One day after 10,000 changes",
		() => dated.between("2026-03-01", "2026-03-01"),
	],
	[
		"Neighbours of 2,000 orphans among 2,000 changes",
		() => alternate.orphans(),
	],
	[
		"A schedule diff after 100 shared years",
		() => engine.diff(history, weekly, "2026-01-01", "2026-01-31").removed,
	],
	[
		"Next five from 100 daily schedules",
		() => engine.upcoming(streams, "2026-03-01", 5),
	],
	[
		"Invoices due in March with 90 business days of grace",
		() => invoices.between("2026-03-01", "2026-03-31", { by: "dueDate" }),
	],
	[
		"One month of a daily series started in 1990",
		() => daily.between("2026-03-01", "2026-03-31"),
	],
	[
		`Compile a series with ${heavy.exceptions?.length} exceptions and ${heavy.changes?.length} changes`,
		() => engine.compile(heavy),
	],
	[
		"One month of that series",
		() => heavyCompiled.between("2026-03-01", "2026-03-31"),
	],
];
for (const args of cases) report(...args);

// Keep the 10,000 live compiled series out of all the preceding workloads.
const day = (i: number) => String(1 + (i % 28)).padStart(2, "0");
const raw = Array.from({ length: 10_000 }, (_, i) => ({
	key: i,
	series: { start: `2020-01-${day(i)}`, rule: { freq: "monthly" } } as Series,
}));
const compiled = raw.map(({ key, series }) => ({
	key,
	series: engine.compile(series),
}));

const bulk: [string, () => unknown, number][] = [
	[
		"One month of 10,000 compiled series, merged",
		() => engine.between(compiled, "2026-03-01", "2026-03-31"),
		7,
	],
	[
		"The same, compiling all 10,000 in the call",
		() => engine.between(raw, "2026-03-01", "2026-03-31"),
		7,
	],
	[
		"A whole year of 10,000 series",
		() => engine.between(compiled, "2026-01-01", "2026-12-31"),
		7,
	],
];
for (const args of bulk) report(...args);
if (sink < 0) console.log(sink);
