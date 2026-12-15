import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { assert, describe, expect, it } from "vite-plus/test";
import { addDays, yearAheadEnd } from "../../shared/dates";
import { createEngine } from "../../src";
import { exportCode, exportICS, exportTest, exportInput } from "./export";
import {
	deleteFollowing,
	type PlaygroundState,
	removeEntry,
	resumeSeries,
} from "./model";
import {
	applyOp,
	followingEdit,
	newStory,
	replay,
	type Op,
	type Step,
} from "./story";
import { encodeShared, decodeShared } from "./share";
import { buildRows } from "./support";
import { termsAt } from "./timeline";

const engine = createEngine();
const start = "2026-01-01";
const entry: PlaygroundState = {
	data: {
		name: "Rent",
		type: "expense",
		amount: 300,
		group: "Can",
		tag: "rent",
	},
	series: { start, rule: { freq: "monthly" } },
};

describe("playground exports", () => {
	it("keeps the full date across the boundaries of four-digit years", () => {
		expect(addDays("0000-01-01", -1)).toBe("-000001-12-31");
		expect(yearAheadEnd("9999-03-01")).toBe("+010000-02-29");
	});

	const run = (text: string): unknown =>
		runInNewContext(text.replace(/^import .*$/gm, ""), {
			createEngine,
			expect,
			it: (_name: string, test: () => void) => test(),
		});

	it("keeps application values in shared patches when a later payment is marked paid", async () => {
		const recurring = { amount: 150, ["__proto__"]: { amount: 95 } };
		const personal = {
			note: "January",
			metadata: { tags: [], info: {}, original: null },
		};
		const state = {
			...entry,
			series: {
				...entry.series,
				changes: [{ from: start, patch: recurring }],
				exceptions: [{ date: start, patch: personal }],
			},
		};
		const link = await decodeShared(
			await encodeShared({
				steps: [
					{ op: { type: "create", entry: state }, text: "Rent" },
					{
						op: { type: "paid", date: "2026-02-01", paid: true },
						text: "Paid",
					},
				],
				selected: 1,
				weekendDays: [6, 7],
				useHolidays: false,
			}),
		);
		expect.assert(link);
		const [, edited] = replay(link.steps, engine);
		expect(edited.skipped).toBeUndefined();
		const plan = engine.compile(edited.state.series);
		expect(plan.occurrence(start)?.patch).toStrictEqual({
			...recurring,
			...personal,
		});
		expect(plan.occurrence("2026-02-01")?.patch).toStrictEqual({
			...recurring,
			paid: true,
		});
		expect(termsAt(edited.state.series, start).patch).toStrictEqual(recurring);
	});

	it("writes a patch field named __proto__ as an own field in generated snippets", () => {
		const patch = { amount: 150, ["__proto__"]: { amount: 95 } };
		const state = {
			...entry,
			series: { start, exceptions: [{ date: start, patch }] },
		};
		const input = exportInput(engine, state, "Rent", {}, 1);
		expect(run(exportCode(input))).toEqual(
			engine.compile(state.series).between(start, start),
		);
		run(exportTest(input));
	});

	it.each([0, 1])("does not read an original past the limit of %i", (limit) => {
		const last = "+999999-12-31";
		const state: PlaygroundState = {
			...entry,
			series: {
				start: last,
				rule: { freq: "yearly", ...(limit === 0 && { byMonth: [1] }) },
			},
		};
		const input = exportInput(engine, state, "Last year", {}, limit);
		expect(input.occurrences.map((o) => o.originalDate)).toEqual(
			limit ? [last] : [],
		);
	});

	it.each([
		["0000-01-01", "-000001-12-31"],
		["+010000-02-01", "+010000-01-31"],
		["+999999-01-01", "+999998-12-31"],
		["-999999-01-01", "-999999-01-01"],
	])(
		"exports a deleted entry starting on %s without payments",
		(start, until) => {
			const state = removeEntry({ ...entry, series: { start } });
			const input = exportInput(engine, state, "Deleted", {}, 1);
			expect(input.series.until).toBe(until);
			expect(run(exportCode(input))).toEqual([]);
		},
	);

	it("exports holiday rule getters, including the substitute across New Year", () => {
		class NewYearsEve {
			get month() {
				return 12;
			}
			get day() {
				return 31;
			}
			get observed() {
				return "next" as const;
			}
		}
		const calendar = { holidayRules: [new NewYearsEve()] };
		const source = createEngine({ calendars: { default: calendar } });
		const state: PlaygroundState = {
			...entry,
			series: { start: "2024-01-01", payment: { roll: "following" } },
		};
		const input = exportInput(source, state, "Substitute", calendar, 1);
		expect(run(exportCode(input))).toMatchObject([{ dueDate: "2024-01-02" }]);
		run(exportTest(input));
	});

	it("uses the same holiday table when recording a calendar method for export", () => {
		class Calendar {
			#days = new Map([[2026, [start]]]);
			holidays(year: number) {
				return this.#days.get(year) ?? [];
			}
		}
		const calendar = new Calendar();
		const source = createEngine({ calendars: { default: calendar } });
		const state: PlaygroundState = {
			...entry,
			series: { start, payment: { roll: "following" } },
		};
		const input = exportInput(source, state, "Rent", calendar, 1);
		expect(run(exportCode(input))).toMatchObject([{ dueDate: "2026-01-02" }]);
		run(exportTest(input));
	});

	it("reuses a one-shot list without turning substitute days into extra holidays", () => {
		let consumed = false;
		const calendar = {
			holidays: {
				*[Symbol.iterator]() {
					if (consumed) throw new Error("Already consumed");
					consumed = true;
					yield "2026-01-05";
				},
			},
			holidayRules: [{ month: 1, day: 3, observed: "next" as const }],
		};
		const source = createEngine({ calendars: { default: calendar } });
		const state: PlaygroundState = {
			...entry,
			series: { start: "2026-01-03", payment: { roll: "following" } },
		};
		for (let i = 0; i < 2; i++) {
			const input = exportInput(source, state, "Rent", calendar, 1);
			expect(input.occurrences[0]?.dueDate).toBe("2026-01-07");
			expect(run(exportCode(input))).toMatchObject([{ dueDate: "2026-01-07" }]);
			run(exportTest(input));
		}
	});

	it("keeps the calendar and rule used to record the expected dates in both snippets", () => {
		const calendar = {
			holidays: [start],
			weekendDays: [6, 7],
			holidayRules: [{ month: 1, day: 2 }],
		};
		const source = createEngine({ calendars: { default: calendar } });
		const byMonthDay = [1];
		const change = { amount: 150 };
		const exception = { note: "Rent" };
		const state: PlaygroundState = {
			...entry,
			series: {
				start,
				rule: { freq: "monthly", byMonthDay, count: 1 },
				payment: { roll: "following" },
				changes: [{ from: start, patch: change }],
				exceptions: [{ date: start, patch: exception }],
			},
		};
		const input = exportInput(source, state, "Rent", calendar, 1);
		calendar.holidays[0] = "2026-01-02";
		calendar.holidayRules[0].day = 3;
		calendar.weekendDays.length = 0;
		byMonthDay[0] = 10;
		change.amount = 450;
		exception.note = "Deposit";
		expect(input.occurrences[0]?.dueDate).toBe("2026-01-05");
		expect(run(exportCode(input))).toMatchObject([
			{ dueDate: "2026-01-05", patch: { amount: 150, note: "Rent" } },
		]);
		run(exportTest(input));
	});

	it("includes inherited schedule, policy and exception fields in generated code", () => {
		const state: PlaygroundState = {
			...entry,
			series: Object.create({
				start,
				rule: Object.create({ freq: "daily", count: 3 }),
				payment: Object.create({ grace: 1 }),
				changes: [
					Object.create({
						from: "2026-01-02",
						payment: Object.create({ grace: 4 }),
					}),
				],
				exceptions: [Object.create({ date: "2026-01-03", cancelled: true })],
			}),
		};
		const input = exportInput(engine, state, "Updated", {}, 3);
		expect(run(exportCode(input))).toMatchObject([
			{ originalDate: start, dueDate: "2026-01-02" },
			{ originalDate: "2026-01-02", dueDate: "2026-01-06" },
		]);
		run(exportTest(input));
	});

	it("keeps the exported range chronological across extended ISO years", () => {
		const state: PlaygroundState = {
			...entry,
			series: {
				start: "9999-12-15",
				rule: { freq: "monthly", count: 3 },
				exceptions: [{ date: "+010000-01-15", moveTo: "9999-12-10" }],
			},
		};
		const input = exportInput(engine, state, "Moved", {}, 3);
		expect([input.from, input.to]).toEqual(["9999-12-10", "+010000-02-15"]);
		expect(input.occurrences.map((o) => o.originalDate)).toEqual([
			"+010000-01-15",
			"9999-12-15",
			"+010000-02-15",
		]);
	});

	it.each(["default", "office days"])(
		"runs both generated snippets with the %s calendar's supplied holidays",
		(name) => {
			const calendar = {
				holidays: (year: number) => (year === 2025 ? [start] : []),
			};
			const source = createEngine({ calendars: { [name]: calendar } });
			const state: PlaygroundState = {
				...entry,
				series: {
					start,
					calendar: name,
					rule: { freq: "monthly", count: 2 },
					changes: [{ from: start, payment: { roll: "following" } }],
					exceptions: [{ date: "2026-02-01", moveTo: start }],
				},
			};
			const input = exportInput(source, state, "Two payments", calendar, 2);
			expect(run(exportCode(input))).toMatchObject([
				{ originalDate: start, date: start, dueDate: "2026-01-02" },
				{ originalDate: "2026-02-01", date: start, dueDate: "2026-01-02" },
			]);
			run(exportTest(input));
		},
	);

	it("keeps event IDs when cancelling later payments and resuming them", () => {
		const created = { type: "create", entry, id: "rent" } as const;
		const events = (state: PlaygroundState) =>
			[
				...exportICS(engine, state, start, created).matchAll(
					/^BEGIN:VEVENT\r\n([\s\S]*?)^END:VEVENT\r?$/gm,
				),
			].map(([event]) => [
				event.match(/^UID:(.*)$/m)?.[1],
				event.includes("STATUS:CANCELLED"),
			]);
		const expected = Array.from(
			{ length: 12 },
			(_, i) =>
				`entry-rent-2026${String(i + 1).padStart(2, "0")}01@payrule.ned.im`,
		);
		const cut = deleteFollowing(entry, "2026-02-01");
		expect(events(entry)).toEqual(expected.map((uid) => [uid, false]));
		expect(events(cut)).toEqual(expected.map((uid, i) => [uid, i > 0]));
		expect(events(removeEntry(cut))).toEqual(
			expected.map((uid) => [uid, true]),
		);
		expect(events(resumeSeries(cut))).toEqual(events(entry));
	});

	it("compares a signed cutoff with original dates by civil day in calendar exports", () => {
		const file = exportICS(
			engine,
			{
				...entry,
				series: {
					start,
					rule: { freq: "monthly", count: 3 },
					until: "+002026-02-01",
				},
			},
			start,
			undefined,
		);
		expect(
			file
				.split("BEGIN:VEVENT")
				.slice(1)
				.map((event) => event.includes("STATUS:CANCELLED")),
		).toEqual([false, false, true]);
	});

	it("cancels by original even if due dates cross the cutoff or export window", () => {
		const finite: PlaygroundState = {
			...entry,
			series: {
				start,
				rule: { freq: "monthly", until: "2026-04-01" },
				exceptions: [
					{ date: start, moveTo: "2026-03-10" },
					{ date: "2026-02-01", cancelled: true },
					{ date: "2026-03-01", moveTo: "2026-01-10" },
					{ date: "2026-04-01", moveTo: "2027-01-01" },
				],
			},
		};
		const file = exportICS(
			engine,
			deleteFollowing(finite, "2026-03-01"),
			start,
			{ type: "create", entry: finite, id: "rent" },
		);
		expect(
			file
				.split("BEGIN:VEVENT")
				.slice(1)
				.map((event) => [
					event.match(/^UID:entry-rent-(\d+)@/m)?.[1],
					event.match(/^DTSTART;VALUE=DATE:(\d+)/m)?.[1],
					event.includes("STATUS:CANCELLED"),
				]),
		).toEqual([
			["20260301", "20260110", true],
			["20260201", "20260201", true],
			["20260101", "20260310", false],
		]);
	});

	it("exports no active calendar events after deleting an entry", () => {
		const created = { type: "create", entry } as const;
		const activeEvents = (state: PlaygroundState) => {
			const ics = exportICS(engine, state, start, created);
			return [
				...ics.matchAll(/^BEGIN:VEVENT\r\n([\s\S]*?)^END:VEVENT\r?$/gm),
			].filter(([event]) => !/^STATUS:CANCELLED\r?$/m.test(event)).length;
		};
		expect(activeEvents(entry)).toBe(12);
		expect(activeEvents(removeEntry(entry))).toBe(0);
	});

	it.each(["Rent", "Create Engine", "Arguments"])(
		"exports %s as a valid ES module",
		(name) => {
			const state = { ...entry, data: { ...entry.data, name } };
			const input = exportInput(
				engine,
				state,
				"Created",
				{ weekendDays: [6, 7], holidays: [] },
				1,
			);
			// Syntax check the complete module without resolving its package import.
			const result = spawnSync(
				process.execPath,
				["--check", "--input-type=module"],
				{
					input: exportCode(input),
					encoding: "utf8",
				},
			);
			expect(result.error).toBeUndefined();
			expect(result.status, result.stderr).toBe(0);
		},
	);
});

describe("playground ledger", () => {
	it.each([
		["2027-02-05", 400],
		["2027-02-06", 401],
	] as const)(
		"shows the engine's payment when shifted from January 2026 to %s",
		(target, days) => {
			const single = {
				...entry,
				series: { start, rule: { freq: "monthly" as const, count: 1 } },
			};
			const shifted = applyOp(
				single,
				{
					type: "editFollowing",
					date: start,
					patch: {},
					days,
					moveTo: target,
				},
				engine,
			);
			const compiled = engine.compile(shifted.series);
			expect(compiled.occurrence(start)?.date).toBe(target);
			const { rows } = buildRows(shifted, compiled, 18);
			expect(rows.map((row) => row.occurrence?.date ?? row.original)).toEqual([
				target,
			]);
		},
	);
});

describe("third review", () => {
	const apply = (state: PlaygroundState, ...ops: Op[]) =>
		ops.reduce((s, op) => applyOp(s, op, engine), state);

	it("applies 'this and following' to the occurrence it starts from", () => {
		const state = apply(
			entry,
			{
				type: "editOnly",
				date: start,
				patch: { amount: 150 },
				moveTo: "2026-01-07",
			},
			{ type: "editFollowing", date: start, patch: { amount: 200 }, days: 8 },
		);
		const compiled = engine.compile(state.series);
		expect(compiled.occurrence(start)).toMatchObject({
			date: "2026-01-09",
			patch: { amount: 200 },
		});
		expect(compiled.occurrence("2026-02-01")).toMatchObject({
			date: "2026-02-09",
			patch: { amount: 200 },
		});
	});

	it("shows a cancelled payment where and as it was", () => {
		const state = apply(
			entry,
			{
				type: "editOnly",
				date: start,
				patch: { amount: 150 },
				moveTo: "2026-01-07",
			},
			{ type: "deleteOnly", date: start },
		);
		const [row] = buildRows(state, engine.compile(state.series), 3).rows;
		expect(row?.cancelled).toBe(true);
		expect(row?.occurrence?.date).toBe("2026-01-07");
		expect(row?.data.amount).toBe(150);
	});

	it("exports every holiday of the calendar, and a deleted entry without payments", () => {
		const calendar = {
			weekendDays: [6, 7],
			holidays: ["2026-12-25", "2026-01-01"],
		};
		const code = exportCode(exportInput(engine, entry, "t", calendar, 1));
		expect(code).toContain('"2026-12-25"');
		const removed = exportInput(engine, removeEntry(entry), "t", calendar, 2);
		expect(removed.occurrences).toEqual([]);
		expect(engine.compile(removed.series).between(start, "2027-12-31")).toEqual(
			[],
		);
	});
});

describe("the selected ledger date", () => {
	it("moves a January exception to the selected day and shifts later payments by the form's delta", () => {
		const moved = applyOp(
			entry,
			{ type: "editOnly", date: start, patch: {}, moveTo: "2026-01-07" },
			engine,
		);
		const [selected] = buildRows(moved, engine.compile(moved.series), 1).rows;
		assert.isDefined(selected);
		const result = applyOp(
			moved,
			followingEdit(
				selected.original,
				{},
				selected.occurrence.date,
				"2026-01-09",
			),
			engine,
		);
		expect(
			engine
				.compile(result.series)
				.upcoming(start, 2)
				.map((o) => o.date),
		).toEqual(["2026-01-09", "2026-02-03"]);
	});
	it("moves only this shifted payment back to its original date", () => {
		const shifted = applyOp(
			entry,
			{ type: "editFollowing", date: start, patch: {}, days: 5 },
			engine,
		);
		const result = applyOp(
			shifted,
			{ type: "editOnly", date: start, patch: {}, moveTo: start },
			engine,
		);
		expect(
			engine
				.compile(result.series)
				.upcoming(start, 2)
				.map((o) => o.date),
		).toEqual([start, "2026-02-06"]);
	});
	it("uses January's calendar to edit the shifted first business day", () => {
		const e = createEngine({ calendars: { default: { holidays: [start] } } });
		const initial: PlaygroundState = {
			...entry,
			series: {
				start: "2025-12-01",
				rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [1] },
				changes: [{ from: "2025-12-01", shift: 1 }],
			},
		};
		const res = applyOp(
			initial,
			{ type: "editFollowing", date: "2026-01-02", patch: { amount: 125 } },
			e,
		);
		expect(e.compile(res.series).occurrence("2026-01-02")).toMatchObject({
			date: "2026-01-03",
			patch: { amount: 125 },
		});
	});
	it("reads cancellation from the compiled occurrence when several records share a date", () => {
		const state = {
			...entry,
			series: {
				start,
				exceptions: [
					{ date: start, cancelled: true },
					{ date: start, patch: { amount: 10 } },
				],
			},
		};
		expect(
			buildRows(state, engine.compile(state.series), 1).rows[0],
		).toMatchObject({ cancelled: true, data: { amount: 10 } });
	});
});

it("exports a regression test covering the selected payment's moved date", () => {
	const state = {
		...entry,
		series: { start, exceptions: [{ date: start, moveTo: "2026-01-07" }] },
	};
	const input = exportInput(
		engine,
		state,
		"Moved",
		{ weekendDays: [], holidays: [] },
		1,
	);
	expect(input.occurrences.map((o) => o.date)).toEqual(["2026-01-07"]);
	expect(exportTest(input)).toContain(
		'["2026-01-01", "2026-01-07", "2026-01-07"]',
	);
});

it("gives separate creations different event UIDs and keeps the UID through a shared-link round trip", async () => {
	const seed: Step = {
		op: { type: "create" },
		text: "Created",
	};
	const rent = newStory([seed]);
	const salary = newStory([seed]);
	const uid = (name: string, op: Op) =>
		exportICS(
			engine,
			{ ...entry, data: { ...entry.data, name } },
			start,
			op,
		).match(/^UID:(.*)$/m)?.[1];
	const first = uid("Rent", rent.steps[0].op);
	expect(first).toBeTruthy();
	expect(uid("Salary", salary.steps[0].op)).not.toBe(first);
	const restored = await decodeShared(
		await encodeShared({ ...rent, weekendDays: [6, 7], useHolidays: false }),
	);
	expect(uid("Rent renamed", restored!.steps[0].op)).toBe(first);
});
