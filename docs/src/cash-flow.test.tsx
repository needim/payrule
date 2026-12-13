import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { applyOp, replay } from "./story";
import { scenarioById } from "./scenarios";
import { buildRows, calendarSpec } from "./support";
import { CashFlow, statusOf } from "./views";

const engine = createEngine({
	calendars: { default: calendarSpec([6, 7], true) },
});
const phone = () => {
	const sample = scenarioById("phone-installments");
	if (!sample) throw new Error("Missing phone story");
	const entry = replay(sample.build(engine), engine).at(-1)?.state;
	if (!entry) throw new Error("Missing phone entry");
	return entry;
};

const cashFlow = (state: ReturnType<typeof phone>, today: string) =>
	renderToStaticMarkup(
		<CashFlow
			engine={engine}
			today={today}
			entries={[{ key: "phone", name: state.data.name, state }]}
		/>,
	);

it("doesn't claim everything is paid when only overdue installments remain", () => {
	const today = "2026-12-13";
	const state = phone();
	const { rows } = buildRows(state, engine.compile(state.series), 10);
	expect(rows.filter((row) => statusOf(row, today) === "overdue")).toHaveLength(
		4,
	);
	expect(cashFlow(state, today)).toContain("No upcoming payments.");
});

it("preserves the phone loan's paid and outstanding amounts when an edit splits a postponement", () => {
	const sample = scenarioById("phone-installments");
	if (!sample) throw new Error("Missing phone story");
	const steps = sample.build(engine);
	const result = replay(
		[
			...steps,
			{
				text: "defer the first paid installment",
				tone: "edit",
				op: { type: "defer", date: "2026-03-15" },
			},
			{
				text: "restore the postponed installment",
				tone: "edit",
				op: { type: "restore", date: "2026-05-15" },
			},
			{
				text: "move every payment by a day",
				tone: "schedule",
				op: {
					type: "setSchedule",
					start: "2026-03-16",
					rule: { freq: "monthly", count: 7 },
				},
			},
			{
				text: "move only the replacement",
				tone: "schedule",
				op: {
					type: "scheduleFrom",
					date: "2026-09-15",
					start: "2026-09-16",
					rule: { freq: "monthly", count: 1 },
				},
			},
		],
		engine,
	);
	expect(result.slice(steps.length).map((step) => step.skipped)).toEqual([
		expect.stringMatching(/paid/),
		expect.stringMatching(/postponement/),
		expect.stringMatching(/postponement/),
		expect.stringMatching(/postponement/),
	]);
	for (const { state } of result.slice(steps.length - 1)) {
		const plan = engine.compile(state.series);
		let paid = 0,
			outstanding = 0;
		for (const date of plan.originals()) {
			const row = plan.occurrence(date);
			if (!row || row.cancelled) continue;
			const payment = { ...state.data, ...row.patch };
			if (payment.paid) paid += payment.amount;
			else outstanding += payment.amount;
		}
		expect({ paid, outstanding }).toEqual({ paid: 9000, outstanding: 19000 });
	}
});

it("uses the occurrence's own name in Next due and its reminder", () => {
	const renamed = applyOp(
		phone(),
		{
			type: "editOnly",
			date: "2026-09-15",
			patch: { name: "Camera" },
		},
		engine,
	);
	const [next, reminders] = cashFlow(renamed, "2026-09-10").split("</section>");
	expect(next).toContain("Camera");
	expect(reminders).toContain("Camera");
});
