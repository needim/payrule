import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Series } from "../src";

type Loan = Series<string, { paid?: boolean; amount?: number }>;
const engine = createEngine();
const start = "2026-01-15";
const february = "2026-02-15";
const march = "2026-03-15";
const april = "2026-04-15";
const may = "2026-05-15";
const rule = { freq: "monthly", count: 4 } as const;
const direct: Loan = { start, rule };
const scheduled: Loan = { start, changes: [{ from: start, rule }] };

function active(loan: Loan) {
	const plan = engine.compile(loan);
	expect(plan.size()).not.toBeNull();
	return [...plan.originals()].filter((day) => {
		const payment = plan.occurrence(day);
		if (!payment) throw Error(`Missing payment on ${day}`);
		return !payment.cancelled;
	});
}

function sync(base: Loan, phone: Loan, laptop: Loan) {
	const reload = (loan: Loan): Loan => JSON.parse(JSON.stringify(loan));
	return (
		[
			[phone, laptop],
			[laptop, phone],
		] as const
	).flatMap(([mine, theirs]) =>
		(["mine", "theirs"] as const).map((prefer) =>
			engine.merge(reload(base), reload(mine), reload(theirs), { prefer }),
		),
	);
}

describe("a deferred payment meets an edit stored on its replacement date", () => {
	it("has no replacement at the end when the two edits lift different limits", () => {
		const base = { start, rule: { ...rule, count: 5 }, until: april };
		const phone = engine.deferOccurrence(base, february);
		const laptop: Loan = { start, rule: { freq: "monthly" }, until: april };
		// Removing the date cap only on the longer plan allows the merged
		// schedule to run indefinitely once the other device removes count.
		const uncapped = { ...phone, rule: base.rule, until: null };
		for (const merged of sync(base, uncapped, laptop)) {
			expect(merged).toMatchObject({ conflicts: [], issues: [], orphans: [] });
			expect(engine.compile(merged.series).size()).toBeNull();
			expect(
				engine.compile(merged.series).occurrence(february)?.cancelled,
			).toBe(true);
		}
	});

	it.each([
		{ name: "a cancellation", edit: { cancelled: true } },
		{ name: "a receipt", edit: { patch: { paid: true } } },
	])("reports $name left by a longer schedule", ({ edit }) => {
		// The fifth payment exists when the phone edits it. Shortening the
		// rule again leaves its exception dormant until another edit uses May.
		const five = engine.editFollowing(scheduled, start, {
			rule: { ...rule, count: 5 },
		});
		const phone = engine.editFollowing(
			engine.editOccurrence(five, may, edit),
			start,
			{ rule },
		);
		const laptop = engine.deferOccurrence(scheduled, february);
		expect(active(phone)).toEqual([start, february, march, april]);
		expect(active(laptop)).toEqual([start, march, april, may]);
		expect(() => engine.deferOccurrence(phone, february)).toThrow(
			/2026-05-15 already has an exception/,
		);
		for (const merged of sync(scheduled, phone, laptop)) {
			expect(merged.issues).toEqual([]);
			expect(merged.conflicts.map((c) => c.path)).toEqual([
				`exceptions[${may}]`,
			]);
			expect(active(merged.series)).toEqual([start, march, april, may]);
			expect(
				engine.compile(merged.series).occurrence(may)?.patch,
			).toBeUndefined();
		}
	});

	it("keeps a carried price separate from a receipt beyond a root rule's old end", () => {
		const priced = engine.editOccurrence(direct, february, {
			patch: { amount: 750 },
		});
		const phone = engine.editOccurrence(
			priced,
			may,
			{ patch: { paid: true } },
			{ allowOrphan: true },
		);
		for (const merged of sync(
			priced,
			phone,
			engine.deferOccurrence(priced, february),
		)) {
			expect(merged.issues).toEqual([]);
			expect(merged.conflicts.map((c) => c.path)).toEqual([
				`exceptions[${may}]`,
			]);
			expect(active(merged.series)).toEqual([start, march, april, may]);
			expect(engine.compile(merged.series).occurrence(may)?.patch).toEqual({
				amount: 750,
			});
		}
	});

	it("protects every replacement when two payments were deferred offline", () => {
		const june = "2026-06-15";
		const phone: Loan = {
			...direct,
			exceptions: [
				{ date: may, cancelled: true },
				{ date: june, patch: { paid: true } },
				{ date: "2026-07-15", patch: { paid: true } },
			],
		};
		const laptop = engine.deferOccurrence(
			engine.deferOccurrence(direct, february),
			march,
		);
		for (const merged of sync(direct, phone, laptop)) {
			expect(merged.conflicts.map((c) => c.path)).toEqual([
				`exceptions[${may}]`,
				`exceptions[${june}]`,
			]);
			expect(active(merged.series)).toEqual([start, april, may, june]);
			expect(
				engine.compile(merged.series).occurrence(june)?.patch,
			).toBeUndefined();
			expect(merged.series.exceptions).toContainEqual({
				date: "2026-07-15",
				patch: { paid: true },
			});
		}
	});
});

describe.each([
	{ name: "the series", base: direct },
	{ name: "the first schedule", base: scheduled },
])("a four-payment loan counted on $name", ({ base }) => {
	it("reports cancelling and deferring the same installment", () => {
		const phone = engine.editOccurrence(base, february, { cancelled: true });
		const laptop = engine.deferOccurrence(base, february);
		for (const merged of sync(base, phone, laptop)) {
			expect(merged.issues).toEqual([]);
			expect(merged.conflicts.length).toBeGreaterThan(0);
		}
	});

	it("reports a competing end without extending the count twice", () => {
		const phone = engine.endBefore(base, april);
		const laptop = engine.deferOccurrence(base, february);
		for (const merged of sync(base, phone, laptop)) {
			expect(merged.issues).toEqual([]);
			// Removing the end later must never uncover a sixth installment.
			const reopened = { ...merged.series, until: null };
			expect(engine.compile(reopened).size()).toBe(5);
			expect(active(reopened)).toEqual([start, march, april, may]);
			expect(merged.series.until).toBe(march);
			expect(active(merged.series)).toEqual([start, march]);
			expect(merged.conflicts.map((c) => c.path)).toEqual(["until"]);
		}
	});

	it("combines two plain cancellations of the same date", () => {
		const cancelled = engine.editOccurrence(base, february, {
			cancelled: true,
		});
		for (const merged of sync(base, cancelled, cancelled)) {
			expect(merged).toMatchObject({ conflicts: [], issues: [], orphans: [] });
			expect(active(merged.series)).toEqual([start, march, april]);
		}
	});

	it("keeps an independent cancellation and one extension", () => {
		const phone = engine.editOccurrence(base, march, { cancelled: true });
		const laptop = engine.deferOccurrence(base, february);
		for (const merged of sync(base, phone, laptop)) {
			expect(merged).toMatchObject({ conflicts: [], issues: [], orphans: [] });
			expect(active(merged.series)).toEqual([start, april, may]);
		}
	});

	it("keeps the deferred price and a separate receipt", () => {
		const priced = engine.editOccurrence(base, february, {
			patch: { amount: 750 },
		});
		const phone = engine.editOccurrence(priced, march, {
			patch: { paid: true },
		});
		const laptop = engine.deferOccurrence(priced, february);
		for (const merged of sync(priced, phone, laptop)) {
			expect(merged).toMatchObject({ conflicts: [], issues: [], orphans: [] });
			expect(active(merged.series)).toEqual([start, march, april, may]);
			const plan = engine.compile(merged.series);
			expect(plan.occurrence(march)?.patch).toEqual({ paid: true });
			expect(plan.occurrence(may)?.patch).toEqual({ amount: 750 });
		}
	});
});
