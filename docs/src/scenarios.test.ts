import { assert, expect, it } from "vite-plus/test";
import * as payrule from "../../src";
import { cases, corpusLines } from "../../scripts/release/corpus";
import { SCENARIOS, scenarioFromHash } from "./scenarios";
import { replay } from "./story";
import corpus from "../../scripts/release/corpus.json" with { type: "json" };

it("opens the course story from the editing guide without changing the default sample", () => {
	expect(scenarioFromHash("#sample")).toBe(SCENARIOS[0]);
	expect(scenarioFromHash("#sample=unknown")).toBeUndefined();
	expect(scenarioFromHash("#z=shared")).toBeUndefined();
	const scenario = scenarioFromHash("#sample=course-fees");
	assert.isDefined(scenario);
	const engine = payrule.createEngine();
	const steps = replay(scenario.build(engine), engine);
	const dates = steps.map(({ state }) =>
		engine
			.compile(state.series)
			.between("2026-01-01", "2026-02-28")
			.map((o) => [o.date, o.dueDate, o.patch?.amount ?? state.data.amount]),
	);
	expect(dates.map((rows) => rows[2])).toEqual([
		["2026-01-15", "2026-01-15", 100],
		["2026-01-15", "2026-01-18", 100],
		["2026-01-15", "2026-01-18", 200],
		["2026-02-05", "2026-02-08", 200],
	]);
	expect(dates[3][1]).toEqual(["2026-02-01", "2026-02-01", 200]);
});

it("links each playground story to exactly one release case", () => {
	const ids = SCENARIOS.map((s) => s.id).sort();
	expect(new Set(ids).size).toBe(ids.length);
	expect(
		cases.flatMap((c) => (c.story === undefined ? [] : [c.story])).sort(),
	).toEqual(ids);
});

it.each(SCENARIOS)("replays $name against the release corpus", (scenario) => {
	// The corpus's own fixture calendar (the Turkish holidays of 2025–2027 as a list), not the
	// playground's, whose rules reach past 2027.
	const calendar = corpus.calendar;
	const engine = payrule.createEngine({ calendars: { default: calendar } });
	const steps = replay(scenario.build(engine), engine);
	expect(steps.flatMap((step) => (step.skipped ? [step.skipped] : []))).toEqual(
		[],
	);
	const recorded = cases.find((c) => c.story === scenario.id);
	assert.isDefined(recorded);
	const final = steps.at(-1)?.state;
	assert.isDefined(final);
	expect(final.removed).toBeFalsy();
	expect([
		...corpusLines(payrule, { ...recorded, calendar, series: final.series }),
	]).toEqual([...corpusLines(payrule, recorded)]);
});
