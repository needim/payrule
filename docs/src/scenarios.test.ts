import { assert, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { cases, corpusLines } from "../../scripts/release/corpus";
import { SCENARIOS } from "./scenarios";
import { replay } from "./story";
import { TR_HOLIDAYS } from "./support";

it.each(SCENARIOS)("replays $name against the release corpus", (scenario) => {
	const calendar = { holidays: TR_HOLIDAYS.map((h) => h.date) };
	const engine = createEngine({ calendars: { default: calendar } });
	const steps = replay(scenario.build(engine), engine);
	expect(steps.flatMap((step) => (step.skipped ? [step.skipped] : []))).toEqual(
		[],
	);
	const recorded = cases.find((c) => c.story === scenario.id);
	assert.isDefined(recorded);
	const final = steps.at(-1)?.state;
	assert.isDefined(final);
	expect(final.removed).toBeFalsy();
	expect(
		corpusLines(createEngine, { ...recorded, calendar, series: final.series }),
	).toEqual(corpusLines(createEngine, recorded));
});
