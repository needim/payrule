import { describe, expect, it } from "vite-plus/test";

import { createEngine, mergeChange, mergeException, type Series } from "../src";

const engine = createEngine();
type Bill = { amount?: number; paid?: boolean; note?: string };

describe("mergeException", () => {
	it("gives the record to store, or null to delete it", () => {
		const row = mergeException<string, Bill>("2026-03-01", null, {
			patch: { paid: true },
		});
		expect(row).toEqual({ date: "2026-03-01", patch: { paid: true } });
		const moved = mergeException("2026-03-01", row, {
			moveTo: "2026-03-04",
			patch: { amount: 5 },
		});
		expect(moved).toEqual({
			date: "2026-03-01",
			patch: { paid: true, amount: 5 },
			moveTo: "2026-03-04",
		});
		expect(
			mergeException("2026-03-01", moved, { moveTo: null, patch: null }),
		).toBeNull();
		expect(
			mergeException<string, Bill>("2026-03-01", undefined, {}),
		).toBeNull();
		expect(
			mergeException<string, Bill>("2026-03-01", null, { cancelled: false }),
		).toBeNull();
	});

	it("takes one field out of a patch, and the patch with its last field", () => {
		const row = { date: "2026-03-01", patch: { paid: true, amount: 5 } };
		expect(
			mergeException<string, Bill>("2026-03-01", row, { unset: ["paid"] }),
		).toEqual({
			date: "2026-03-01",
			patch: { amount: 5 },
		});
		expect(
			mergeException<string, Bill>("2026-03-01", row, {
				unset: ["paid", "amount"],
			}),
		).toBeNull();
		// Set and unset in one edit: the unset wins.
		expect(
			mergeException<string, Bill>("2026-03-01", row, {
				patch: { note: "x" },
				unset: ["note", "paid"],
			}),
		).toEqual({ date: "2026-03-01", patch: { amount: 5 } });
		expect(
			mergeException<string, Bill>("2026-03-01", row, {
				cancelled: true,
				unset: null,
			}),
		).toEqual({ ...row, cancelled: true });
		// An empty patch isn't stored.
		expect(
			mergeException<string, Bill>("2026-03-01", null, {
				patch: {},
				cancelled: true,
			}),
		).toEqual({ date: "2026-03-01", cancelled: true });
	});

	it("folds several stored records, and writes the date it is given", () => {
		expect(
			mergeException<string, Bill>(
				"2026-03-01",
				[
					{ date: "2026-03-01", patch: { amount: 1 }, cancelled: true },
					{ date: "2026-03-01", patch: { amount: 2 }, cancelled: false },
				],
				{ date: "2026-09-09" } as never,
			),
		).toEqual({ date: "2026-03-01", patch: { amount: 2 }, cancelled: false });
	});

	it("the engine's edit takes unset too", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		series = engine.editOccurrence(series, "2026-03-01", {
			patch: { paid: true, amount: 5 },
		});
		series = engine.editOccurrence(series, "2026-03-01", { unset: ["paid"] });
		expect(series.exceptions).toEqual([
			{ date: "2026-03-01", patch: { amount: 5 } },
		]);
	});
});

describe("mergeChange", () => {
	it("accepts empty edits and patch removals on a stored schedule", () => {
		const from = "2026-01-01";
		const row = { from, rule: null, patch: { amount: 500 } };
		const undefinedPatch = Object.fromEntries([["patch", undefined]]);
		for (const empty of [
			{ unset: [] },
			{ patch: {} },
			undefinedPatch,
			{ patch: { amount: undefined } },
		])
			expect(
				mergeChange<string, Record<string, unknown>>(from, row, empty),
			).toEqual(row);
		expect(mergeChange(from, row, { unset: ["amount"] })).toEqual({
			from,
			rule: null,
		});
	});

	it("refuses to collapse a schedule and a dated edit into one storage row", () => {
		const from = "2026-06-01";
		expect(() =>
			mergeChange(from, { from, rule: null }, { patch: { amount: 150 } }),
		).toThrow(/separately/);
		expect(() =>
			mergeChange(from, { from, patch: { amount: 150 } }, { rule: null }),
		).toThrow(/separately/);
		expect(() =>
			mergeChange<string, Bill>(
				from,
				[
					{ from, rule: null },
					{ from, patch: { amount: 150 } },
				],
				{},
			),
		).toThrow(/separately/);
	});

	it("gives the record to store, or null to delete it", () => {
		const row = mergeChange<string, Bill>("2026-06-01", null, {
			patch: { amount: 1100 },
		});
		expect(row).toEqual({ from: "2026-06-01", patch: { amount: 1100 } });
		const paused = mergeChange(
			"2026-06-01",
			{
				from: "2026-06-01",
				rule: { freq: "monthly" },
				patch: { amount: 1100 },
			},
			{ rule: null, shift: 2 },
		);
		expect(paused).toEqual({
			from: "2026-06-01",
			patch: { amount: 1100 },
			rule: null,
			shift: 2,
		});
		expect(mergeChange("2026-06-01", row, { unset: ["amount"] })).toBeNull();
		expect(mergeChange("2026-06-01", row, { patch: null })).toBeNull();
		expect(
			mergeChange<string, Bill>(
				"2026-06-01",
				[row!, { from: "2026-06-01", shift: 1 }],
				{
					from: "2026-01-01",
				} as never,
			),
		).toEqual({ from: "2026-06-01", patch: { amount: 1100 }, shift: 1 });
	});

	it("the engine's edit takes unset too", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		series = engine.editFollowing(series, "2026-03-01", {
			patch: { amount: 5, note: "x" },
		});
		series = engine.editFollowing(series, "2026-03-01", { unset: ["note"] });
		expect(series.changes).toEqual([
			{ from: "2026-03-01", patch: { amount: 5 } },
		]);
	});
});

describe("moveException", () => {
	const base: Series<string, Bill> = {
		start: "2026-01-15",
		rule: { freq: "monthly" },
		changes: [
			{ from: "2026-04-01", rule: { freq: "monthly", byMonthDay: [26] } },
		],
		exceptions: [
			{ date: "2026-06-15", patch: { amount: 1250 } },
			{ date: "2026-07-26", patch: { paid: true } },
		],
	};

	it("carries an orphan onto the occurrence chosen for it", () => {
		const [orphan] = engine.compile(base).orphans();
		expect(orphan).toEqual({
			date: "2026-06-15",
			before: "2026-05-26",
			after: "2026-06-26",
		});
		const carried = engine.moveException(base, "2026-06-15", "2026-06-26");
		expect(carried.exceptions).toEqual([
			{ date: "2026-06-26", patch: { amount: 1250 } },
			{ date: "2026-07-26", patch: { paid: true } },
		]);
		expect(engine.compile(carried).orphans()).toEqual([]);
		expect(base.exceptions).toHaveLength(2);
	});

	it("refuses a taken occurrence unless asked to merge, the occurrence's own fields winning", () => {
		expect(() =>
			engine.moveException(base, "2026-06-15", "2026-07-26"),
		).toThrow(
			'2026-07-26 already has an exception; pass onCollision: "merge" to merge them',
		);
		const twice: Series<string, Bill> = {
			...base,
			exceptions: [
				{ date: "2026-06-15", patch: { amount: 1250, paid: false } },
				{ date: "2026-07-26", patch: { paid: true } },
			],
		};
		expect(
			engine.moveException(twice, "2026-06-15", "2026-07-26", {
				onCollision: "merge",
			}).exceptions,
		).toEqual([{ date: "2026-07-26", patch: { amount: 1250, paid: true } }]);
	});

	it("needs an exception to move and an occurrence to move it to", () => {
		expect(() =>
			engine.moveException(base, "2026-06-16", "2026-06-26"),
		).toThrow("No exception is stored for 2026-06-16");
		expect(() =>
			engine.moveException(base, "2026-06-15", "2026-06-27"),
		).toThrow("2026-06-27 is not an original date of the series");
		// Onto itself: nothing moves, and an empty record goes.
		const same = engine.moveException(base, "2026-07-26", "2026-07-26");
		expect(same.exceptions).toEqual(base.exceptions);
		const empty: Series<string, Bill> = {
			...base,
			exceptions: [{ date: "2026-06-15" }],
		};
		expect(
			engine.moveException(empty, "2026-06-15", "2026-06-26").exceptions,
		).toEqual([]);
	});
});

describe("edits of existing records", () => {
	it("a database's empty columns in a later record clear nothing", () => {
		const date = "2026-04-01";
		const rows = [
			{ date, cancelled: true, moveTo: "2026-04-03", patch: { amount: 1250 } },
			{ date, cancelled: null, moveTo: null, dueDate: null, patch: null },
		];
		expect(mergeException<string, Bill>(date, rows, {})).toEqual(rows[0]);
		const changes = [
			{
				from: date,
				shift: 5,
				patch: { amount: 5 },
				rule: { freq: "monthly" as const },
			},
			{ from: date, shift: null, patch: null, start: null },
			{ from: date, rule: null },
		];
		expect(mergeChange<string, Bill>(date, changes, {})).toEqual({
			from: date,
			shift: 5,
			patch: { amount: 5 },
			rule: null,
		});
		// The edit itself still clears with null.
		expect(
			mergeException<string, Bill>(date, rows, { cancelled: null }),
		).toEqual({
			date,
			moveTo: "2026-04-03",
			patch: { amount: 1250 },
		});
	});

	it("a row with columns of its own is still deleted when it says nothing", () => {
		const row = { id: 7, date: "2026-03-01", patch: { paid: true } };
		expect(
			mergeException<string, Bill>("2026-03-01", row, { unset: ["paid"] }),
		).toBeNull();
		expect(
			mergeChange<string, Bill>(
				"2026-03-01",
				{ id: 7, from: "2026-03-01", shift: 1 } as never,
				{
					shift: null,
				},
			),
		).toBeNull();
		expect(
			mergeException<string, Bill>("2026-03-01", row, { cancelled: true }),
		).toEqual({
			...row,
			cancelled: true,
		});
	});
});
