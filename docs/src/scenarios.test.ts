import { assert, expect, it } from "vite-plus/test";
import * as payrule from "../../src";
import { cases, corpusLines } from "../../scripts/release/corpus";
import { SCENARIOS } from "./scenarios";
import { replay } from "./story";
import { TR_HOLIDAYS } from "./support";

it("links each playground story to exactly one release case", () => {
	const ids = SCENARIOS.map((s) => s.id).sort();
	expect(new Set(ids).size).toBe(ids.length);
	expect(
		cases.flatMap((c) => (c.story === undefined ? [] : [c.story])).sort(),
	).toEqual(ids);
});

it.each(SCENARIOS)("replays $name against the release corpus", (scenario) => {
	const calendar = { holidays: TR_HOLIDAYS.map((h) => h.date) };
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
