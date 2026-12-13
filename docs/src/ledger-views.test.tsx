import { renderToStaticMarkup } from "react-dom/server";
import { assert, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import type { PlaygroundState } from "./model";
import { SCENARIOS } from "./scenarios";
import { decodeShared, encodeShared } from "./share";
import { newStory, replay, type Step } from "./story";
import { buildRows, calendarSpec } from "./support";
import { CashFlow, flowCompanions, MonthView, type Companion } from "./views";

const engine = createEngine({
	calendars: { default: calendarSpec([6, 7], true) },
});
const samples = new Map(SCENARIOS.map((s) => [s.id, s.build(engine)]));
function sample(id: string) {
	const steps = samples.get(id);
	assert.isDefined(steps);
	return steps;
}
function entry(steps: Step[]) {
	const last = replay(steps, engine).at(-1);
	assert.isDefined(last);
	return last.state;
}

function flow(state: PlaygroundState, today: string, others: Companion[] = []) {
	return renderToStaticMarkup(
		<CashFlow
			engine={engine}
			entries={[{ key: "current", name: state.data.name, state }, ...others]}
			today={today}
		/>,
	);
}

const text = (html: string) =>
	html
		.replace(/<[^>]*>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
const month = (html: string, label: string) =>
	text(html.split(`aria-label="${label}, by entry"`)[1].split("</tr>")[0]);

it.each(["rent", undefined])(
	"counts the rent once after renaming and reopening a story with source %s",
	async (id) => {
		const story = newStory(sample("rent"), id);
		const rename: Step = {
			op: { type: "editAll", patch: { name: "My rent" }, overwrite: false },
			text: "Renamed",
			tone: "edit",
		};
		const restored = await decodeShared(
			await encodeShared({
				steps: [...story.steps, rename],
				selected: story.steps.length,
				weekendDays: [6, 7],
				useHolidays: true,
			}),
		);
		assert.isNotNull(restored);
		const creation = restored.steps[0].op;
		if (id) expect(creation).toMatchObject({ scenarioId: id });
		const others = flowCompanions(engine, samples, creation).filter((c) =>
			["rent", "card", "loan"].includes(c.key),
		);
		expect(others.map((c) => c.key)).toEqual(["card", "loan"]);
		const html = flow(entry(restored.steps), "2026-12-13", others);
		expect(text(html)).toContain("My rent 31 Dec 2026 −₺28.750");
		expect(month(html, "Dec 2026")).toContain("Dec 2026 — −₺46.750");
		expect(text(html)).toContain("Out −₺476.800");
	},
);

it("uses the original sample ID even if the sample itself has changed since the link was made", () => {
	const old = entry(sample("rent"));
	const others = flowCompanions(engine, samples, {
		type: "create",
		scenarioId: "rent",
		entry: { ...old, data: { ...old.data, name: "Office rent" } },
	});
	expect(others.map((c) => c.key)).not.toContain("rent");
	expect(others.map((c) => c.key)).toContain("office-rent");
});

it("counts the client invoice in the same month as Next due", () => {
	const html = flow(entry(sample("invoice")), "2026-07-28");
	expect(text(html)).toContain("14 Aug 2026 +₺48.000");
	expect(month(html, "Jun 2026")).toContain("Jun 2026 +₺96.000");
	expect(month(html, "Jul 2026")).toContain("Jul 2026 — — —");
	expect(month(html, "Aug 2026")).toContain("Aug 2026 +₺48.000");
	expect(text(html)).toContain("In · 12 months +₺532.500");
});

it("includes payments rolled into the twelve-month window from either side", () => {
	const first = entry(sample("invoice"));
	const html = flow(
		{
			...first,
			series: {
				start: "2026-01-31",
				rule: { freq: "monthly", interval: 13, count: 2, skip: "backward" },
				exceptions: [
					{ date: "2026-01-31", dueDate: "2026-02-01" },
					{ date: "2027-02-28", dueDate: "2027-01-31", patch: { amount: 100 } },
				],
			},
		},
		"2026-07-28",
	);
	expect(month(html, "Feb 2026")).toContain("Feb 2026 +₺48.000");
	expect(month(html, "Jan 2027")).toContain("Jan 2027 +₺100");
	expect(text(html)).toContain("In · 12 months +₺48.100");
});

const calendar = (state: PlaygroundState, limit: number) => {
	const { rows } = buildRows(state, engine.compile(state.series), limit);
	return renderToStaticMarkup(
		<MonthView
			rows={rows}
			today="2026-12-13"
			weekendDays={[6, 7]}
			useHolidays
			onOpen={() => {}}
			explain={() => []}
		/>,
	);
};

it("includes the first unpaid year and extends a sparse calendar with the list", () => {
	const insurance = entry(sample("insurance"));
	const initial = calendar(insurance, 18);
	expect(initial).toContain('aria-label="26 Feb 2027"');
	expect(initial).toContain('aria-label="Feb 2041"');
	expect(initial).not.toContain('aria-label="Feb 2042"');
	const more = calendar(insurance, 30);
	expect(more).toContain('aria-label="Feb 2053"');
	expect(more.match(/class="month"/g)).toHaveLength(30);
});

it("makes both ends of a backward roll interactive and shows a single negative sign", () => {
	const html = calendar(entry(sample("insurance")), 3);
	for (const day of [27, 28]) {
		expect(html).toMatch(
			new RegExp(`<button[^>]*aria-label="${day} Feb 2026"[^>]*>`),
		);
	}
	expect(text(html)).toContain("#03 −1d");
	expect(html).not.toContain("+-1d");
});

it("keeps the due day reachable even when grace spans several months", () => {
	const state = entry(sample("invoice"));
	const html = calendar(
		{ ...state, series: { start: "2026-01-01", payment: { grace: 90 } } },
		1,
	);
	expect(html).toContain('aria-label="01 Apr 2026"');
	expect(text(html)).toContain("#01 +90d");
});
