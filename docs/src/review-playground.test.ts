import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { exportCode, exportICS, exportInput } from "./export";
import { editFollowing, type PlaygroundState, removeEntry } from "./model";
import { buildRows } from "./support";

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
	it("exports no active calendar events after deleting an entry", () => {
		const created = { type: "create", ...entry };
		const activeEvents = (state: PlaygroundState) => {
			const ics = exportICS(engine, state, start, created);
			return [
				...ics.matchAll(/^BEGIN:VEVENT\r\n([\s\S]*?)^END:VEVENT\r?$/gm),
			].filter(([event]) => !/^STATUS:CANCELLED\r?$/m.test(event)).length;
		};
		expect(activeEvents(entry)).toBe(12);
		expect(activeEvents(removeEntry(entry))).toBe(0);
	});

	it.each(["Rent", "Create Engine"])(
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
	it.each(["2027-02-05", "2027-02-06"])(
		"shows the engine's payment when shifted from January 2026 to %s",
		(target) => {
			const single = {
				...entry,
				series: { start, rule: { freq: "monthly" as const, count: 1 } },
			};
			const shifted = editFollowing(single, start, start, {}, target);
			const compiled = engine.compile(shifted.series);
			expect(compiled.occurrence(start)?.date).toBe(target);
			const { rows } = buildRows(shifted, compiled, 18);
			expect(rows.map((row) => row.occurrence?.date ?? row.original)).toEqual([
				target,
			]);
		},
	);
});
