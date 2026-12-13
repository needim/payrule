import type { Engine } from "../../src";
import { type PlaygroundState, initialState } from "./model";
import { describe, formatDate } from "./schedule";
import { applyOp, type Op, type Step, type Tone } from "./story";
import { formatMoney } from "./support";

/** A ready-made story that shows one part of payrule at work. */
/** The menu's sections: what a story is mostly about. */
export const SCENARIO_GROUPS = [
	{ id: "edits", label: "Edits" },
	{ id: "schedules", label: "Schedules" },
	{ id: "business", label: "Business days" },
] as const;

export type ScenarioGroup = (typeof SCENARIO_GROUPS)[number]["id"];

export interface Scenario {
	id: string;
	group: ScenarioGroup;
	name: string;
	/** What it shows, in one line for the menu. */
	shows: string;
	build: (engine: Engine<string>) => Step[];
}

/** Original date of occurrence #n (deleted ones counted) in a state. */
export function originalAt(
	engine: Engine<string>,
	state: PlaygroundState,
	n: number,
): string {
	let k = 0;
	for (const original of engine.compile(state.series).originals())
		if (++k === n) return original;
	throw new Error(`No occurrence #${n}`);
}

/** Writes a story step by step, keeping the state so later steps can find their occurrences. */
function author(engine: Engine<string>, entry: PlaygroundState) {
	const { data, series } = entry;
	const schedule = describe(
		series.start,
		series.rule ?? null,
		series.payment ?? undefined,
	);
	const steps: Step[] = [
		{
			op: { type: "create", entry },
			text: `Created ${data.name}`,
			detail: `${formatMoney(data.amount)} ${data.type}, ${schedule.charAt(0).toLowerCase()}${schedule.slice(1)}`,
			tone: "create",
		},
	];
	let state = entry;
	return {
		steps,
		at: (n: number) => originalAt(engine, state, n),
		add(op: Op, text: string, tone: Tone, detail?: string) {
			steps.push({ op, text, tone, ...(detail && { detail }) });
			state = applyOp(state, op, engine);
		},
	};
}

const entry = (
	data: Omit<PlaygroundState["data"], "paid" | "note">,
	series: PlaygroundState["series"],
): PlaygroundState => ({ data, series });

export const SCENARIOS: Scenario[] = [
	{
		id: "salary",
		group: "edits",
		name: "Salary",
		shows:
			"Edits one by one and from a date on, a skipped month, a raise, a new schedule",
		build(engine) {
			const s = author(engine, initialState);
			s.add(
				{ type: "paid", date: s.at(1), paid: true },
				"marked as paid",
				"paid",
			);
			s.add(
				{
					type: "editOnly",
					date: s.at(2),
					patch: { amount: 62_500, note: "Year-end bonus" },
				},
				"amount ₺62.500",
				"edit",
				"Only this occurrence · note “Year-end bonus”",
			);
			s.add(
				{ type: "deleteOnly", date: s.at(4) },
				"cancelled",
				"delete",
				"Only this occurrence (unpaid leave)",
			);
			s.add(
				{ type: "editFollowing", date: s.at(6), patch: { amount: 55_000 } },
				"amount ₺55.000",
				"edit",
				"This and following occurrences (raise)",
			);
			const eighth = s.at(8);
			s.add(
				{
					type: "scheduleFrom",
					date: eighth,
					start: eighth,
					rule: { freq: "weekly", interval: 2, byWeekday: ["FR"] },
				},
				"every 2 weeks on Friday from here",
				"schedule",
				"After the 7th payment, paid biweekly",
			);
			s.add(
				{ type: "editFollowing", date: s.at(8), patch: { amount: 27_500 } },
				"amount ₺27.500",
				"edit",
				"This and following occurrences",
			);
			s.add(
				{ type: "editOnly", date: s.at(3), patch: {}, moveTo: "2026-01-23" },
				`moved to ${formatDate("2026-01-23")}`,
				"edit",
				"Only this occurrence",
			);
			return s.steps;
		},
	},
	{
		id: "rent",
		group: "schedules",
		name: "Rent on the 31st",
		shows:
			"Short months: the last day instead, then months without a 31st left out",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Rent",
						type: "expense",
						amount: 25_000,
						tag: "home",
						group: "Flat",
					},
					{
						start: "2026-01-31",
						rule: { freq: "monthly", byMonthDay: [31], skip: "backward" },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(3) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "editFollowing", date: s.at(5), patch: { amount: 28_750 } },
				"amount ₺28.750",
				"edit",
				"This and following occurrences (yearly increase)",
			);
			const eighth = s.at(8);
			s.add(
				{
					type: "scheduleFrom",
					date: eighth,
					start: eighth,
					rule: { freq: "monthly", byMonthDay: [31], skip: "omit" },
				},
				"monthly on the 31st, skipping shorter months",
				"schedule",
				"A month without a 31st has no payment",
			);
			return s.steps;
		},
	},
	{
		id: "card",
		group: "business",
		name: "Credit card on the 15th",
		shows:
			"Due 10 days after the statement, rolled past weekends and public holidays",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Credit card",
						type: "expense",
						amount: 18_000,
						tag: "card",
						group: "Bank",
					},
					{
						start: "2026-01-15",
						rule: { freq: "monthly", byMonthDay: [15] },
						payment: { grace: 10, roll: "following" },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(3) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "editOnly", date: s.at(4), patch: { amount: 22_340 } },
				"amount ₺22.340",
				"edit",
				"Only this occurrence (a bigger statement)",
			);
			const seventh = s.at(7);
			s.add(
				{
					type: "scheduleFrom",
					date: seventh,
					start: seventh,
					rule: { freq: "monthly", byMonthDay: [15] },
					payment: { grace: 10, roll: "modifiedFollowing" },
				},
				"due the next business day, unless it changes month",
				"schedule",
				"Modified following from here",
			);
			return s.steps;
		},
	},
	{
		id: "loan",
		group: "schedules",
		name: "12-month loan",
		shows: "A fixed number of payments, grace in business days, paid off early",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Car loan",
						type: "expense",
						amount: 9_850,
						tag: "loan",
						group: "Bank",
					},
					{
						start: "2026-02-05",
						rule: { freq: "monthly", byMonthDay: [5], count: 12 },
						payment: { grace: 2, graceUnit: "businessDays" },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(5) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{
					type: "editOnly",
					date: s.at(6),
					patch: { amount: 30_000, note: "Paid extra" },
				},
				"amount ₺30.000",
				"edit",
				"Only this occurrence · note “Paid extra”",
			);
			s.add(
				{ type: "deleteFollowing", date: s.at(10) },
				"and following cancelled",
				"delete",
				"Paid off early: the series ends before it",
			);
			return s.steps;
		},
	},
	{
		id: "phone-installments",
		group: "edits",
		name: "Installments, one put off",
		shows:
			"A payment postponed to the end: cancelled, one more after the last, at its own amount",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Phone",
						type: "expense",
						amount: 4_500,
						tag: "installments",
						group: "Can",
					},
					{
						start: "2026-03-15",
						rule: { freq: "monthly", byMonthDay: [15], count: 6 },
						payment: { roll: "following" },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(2) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "editFollowing", date: s.at(5), patch: { amount: 5_000 } },
				"amount ₺5.000",
				"edit",
				"This and following occurrences (the price goes up)",
			);
			s.add(
				{ type: "defer", date: s.at(3) },
				"postponed to the end",
				"edit",
				"Cancelled here, one more payment after the last, still ₺4.500",
			);
			return s.steps;
		},
	},
	{
		id: "course-fees",
		group: "schedules",
		name: "Course fees",
		shows:
			"A price rise stays on its date while extra time to pay follows the last two installments",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "English course",
						type: "expense",
						amount: 100,
						tag: "education",
						group: "Can",
					},
					{ start: "2026-01-01", rule: { freq: "weekly", count: 4 } },
				),
			);
			const third = s.at(3);
			s.add(
				{
					type: "scheduleFrom",
					date: third,
					start: third,
					rule: { freq: "weekly", count: 2 },
					payment: { grace: 3 },
				},
				"Three extra days to pay",
				"schedule",
				"Can gets three extra days for the last two installments, starting on 15 January.",
			);
			s.add(
				{ type: "editFollowing", date: third, patch: { amount: 200 } },
				"Course fee rises to ₺200",
				"edit",
				"The school raises its price for everyone from 15 January.",
			);
			const first = s.at(1);
			s.add(
				{
					type: "scheduleFrom",
					date: first,
					start: first,
					rule: { freq: "monthly" },
				},
				"First two installments now monthly",
				"schedule",
				"Can owes ₺200 on 1 February. The extra three days start with the third installment on 5 February.",
			);
			return s.steps;
		},
	},
	{
		id: "biweekly",
		group: "schedules",
		name: "Every other Friday",
		shows: "A weekly rule with an interval, a payment moved off a holiday",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Retainer",
						type: "income",
						amount: 14_000,
						tag: "freelance",
						group: "Studio",
					},
					{
						start: "2026-01-09",
						rule: { freq: "weekly", interval: 2, byWeekday: ["FR"] },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(4) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "editOnly", date: s.at(9), patch: {}, moveTo: "2026-04-30" },
				`moved to ${formatDate("2026-04-30")}`,
				"edit",
				"Only this occurrence (1 May is a holiday)",
			);
			s.add(
				{ type: "editFollowing", date: s.at(11), patch: { amount: 15_500 } },
				"amount ₺15.500",
				"edit",
				"This and following occurrences",
			);
			return s.steps;
		},
	},
	{
		id: "insurance",
		group: "business",
		name: "Insurance on 29 February",
		shows:
			"A yearly date that only leap years have, due the business day before",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Insurance",
						type: "expense",
						amount: 12_000,
						tag: "insurance",
						group: "Car",
					},
					{
						start: "2024-02-29",
						rule: {
							freq: "yearly",
							byMonth: [2],
							byMonthDay: [29],
							skip: "backward",
						},
						payment: { roll: "preceding" },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(3) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "editFollowing", date: s.at(4), patch: { amount: 13_800 } },
				"amount ₺13.800",
				"edit",
				"This and following occurrences (renewal)",
			);
			return s.steps;
		},
	},
	{
		id: "gym",
		group: "schedules",
		name: "Paused membership",
		shows: "A schedule with no occurrences for a while, then back on",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Gym",
						type: "expense",
						amount: 1_500,
						tag: "sport",
						group: "Me",
					},
					{ start: "2026-01-03", rule: { freq: "monthly", byMonthDay: [3] } },
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(4) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "scheduleFrom", date: s.at(5), start: s.at(5), rule: null },
				"paused from here",
				"schedule",
				"No payments until it's back on",
			);
			s.add(
				{
					type: "scheduleFrom",
					date: "2026-09-03",
					start: "2026-09-03",
					rule: { freq: "monthly", byMonthDay: [3] },
				},
				"back on",
				"schedule",
				"Monthly again on the 3rd",
			);
			return s.steps;
		},
	},
	{
		id: "office-rent",
		group: "business",
		name: "Rent on the last business day",
		shows:
			"The rule picks business days itself, so a holiday week moves the date, not just the due date",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Office rent",
						type: "expense",
						amount: 36_000,
						tag: "office",
						group: "Studio",
					},
					{
						start: "2026-01-30",
						rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(4) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "paid", date: s.at(5), paid: true },
				"marked as paid",
				"paid",
				"the last business day of May: the 26th, with the Sacrifice Feast after it",
			);
			s.add(
				{ type: "editFollowing", date: s.at(7), patch: { amount: 41_400 } },
				"amount ₺41.400",
				"edit",
				"This and following occurrences (yearly increase)",
			);
			s.add(
				{
					type: "scheduleFrom",
					date: "2027-01-01",
					start: "2027-01-01",
					rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [1] },
				},
				"first business day from here",
				"schedule",
				"Paid in advance; 1 January is a holiday",
			);
			return s.steps;
		},
	},
	{
		id: "invoice",
		group: "business",
		name: "Invoice, net 10 business days",
		shows:
			"Grace counted in business days stretches over holidays, then net 30 calendar days rolled forward",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Client invoice",
						type: "income",
						amount: 48_000,
						tag: "freelance",
						group: "Studio",
					},
					{
						start: "2026-01-15",
						rule: { freq: "monthly", byMonthDay: [15] },
						payment: { grace: 10, graceUnit: "businessDays" },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(2) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{
					type: "editOnly",
					date: s.at(3),
					patch: { amount: 52_500, note: "Extra sprint" },
				},
				"amount ₺52.500",
				"edit",
				"Only this occurrence · note “Extra sprint”",
			);
			const seventh = s.at(7);
			s.add(
				{
					type: "scheduleFrom",
					date: seventh,
					start: seventh,
					rule: { freq: "monthly", byMonthDay: [15] },
					payment: { grace: 30, roll: "following" },
				},
				"net 30 days, then the next business day",
				"schedule",
				"New contract: calendar days from here",
			);
			return s.steps;
		},
	},
	{
		id: "last-friday",
		group: "schedules",
		name: "Last Friday of the month",
		shows:
			"A weekday by position: the last Friday, rolled back off a holiday, then the first Monday",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Coworking desk",
						type: "expense",
						amount: 4_200,
						tag: "work",
						group: "Studio",
					},
					{
						start: "2026-01-30",
						rule: { freq: "monthly", byWeekday: ["-1FR"] },
						payment: { roll: "preceding" },
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(3) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "editFollowing", date: s.at(5), patch: { amount: 4_800 } },
				"amount ₺4.800",
				"edit",
				"This and following occurrences (new price)",
			);
			const ninth = s.at(9);
			s.add(
				{
					type: "scheduleFrom",
					date: ninth,
					start: ninth,
					rule: { freq: "monthly", byWeekday: ["1MO"] },
					payment: { roll: "preceding" },
				},
				"monthly on the first Monday from here",
				"schedule",
				"Billed at the start of the month instead",
			);
			return s.steps;
		},
	},
	{
		id: "lessons",
		group: "schedules",
		name: "Lessons until the end of term",
		shows:
			"Twice a week with an end date, a lesson cancelled, then a summer course on three days",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Swimming lessons",
						type: "expense",
						amount: 650,
						tag: "kids",
						group: "Kids",
					},
					{
						start: "2026-02-03",
						rule: {
							freq: "weekly",
							byWeekday: ["TU", "TH"],
							until: "2026-06-11",
						},
					},
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(6) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "deleteOnly", date: s.at(24) },
				"cancelled",
				"delete",
				"Only this occurrence (no lesson on 23 April)",
			);
			s.add(
				{
					type: "scheduleFrom",
					date: "2026-06-15",
					start: "2026-06-15",
					rule: {
						freq: "weekly",
						byWeekday: ["MO", "WE", "FR"],
						until: "2026-07-31",
					},
				},
				"Mon, Wed and Fri from here",
				"schedule",
				`Summer course, until ${formatDate("2026-07-31")}`,
			);
			s.add(
				{ type: "editFollowing", date: "2026-06-15", patch: { amount: 750 } },
				"amount ₺750",
				"edit",
				"This and following occurrences (summer price)",
			);
			return s.steps;
		},
	},
	{
		id: "phone",
		group: "edits",
		name: "Billing day shifted",
		shows:
			"Following occurrences shifted 5 days, a one-off move undone, then shifted back",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Phone bill",
						type: "expense",
						amount: 450,
						tag: "phone",
						group: "Home",
					},
					{ start: "2026-01-10", rule: { freq: "monthly", byMonthDay: [10] } },
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(3) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "editFollowing", date: s.at(4), patch: {}, days: 5 },
				`moved to ${formatDate("2026-04-15")}`,
				"edit",
				"This and following occurrences, all shifted by the same days (new billing day)",
			);
			s.add(
				{
					type: "editOnly",
					date: s.at(5),
					patch: { amount: 520 },
					moveTo: "2026-05-18",
				},
				`amount ₺520, moved to ${formatDate("2026-05-18")}`,
				"edit",
				"Only this occurrence",
			);
			s.add(
				{ type: "undo", date: s.at(5) },
				"changes undone",
				"edit",
				"Back to the 15th and ₺450, the shift stays",
			);
			s.add(
				{ type: "editFollowing", date: s.at(8), patch: {}, days: -5 },
				`moved to ${formatDate("2026-08-10")}`,
				"edit",
				"This and following occurrences, all shifted by the same days (back to the 10th)",
			);
			return s.steps;
		},
	},
	{
		id: "internet",
		group: "edits",
		name: "Contract cancelled, then kept",
		shows:
			"A bounced payment, a note and a price rise that add up, an early end undone",
		build(engine) {
			const s = author(
				engine,
				entry(
					{
						name: "Internet",
						type: "expense",
						amount: 600,
						tag: "internet",
						group: "Home",
					},
					{ start: "2026-01-20", rule: { freq: "monthly", byMonthDay: [20] } },
				),
			);
			s.add(
				{ type: "paidUpTo", date: s.at(4) },
				"and all before marked as paid",
				"paid",
			);
			s.add(
				{ type: "paid", date: s.at(4), paid: false },
				"marked as unpaid",
				"paid",
				"The card payment bounced",
			);
			s.add(
				{
					type: "editFollowing",
					date: s.at(5),
					patch: { note: "Fibre upgrade" },
				},
				"note “Fibre upgrade”",
				"edit",
				"This and following occurrences",
			);
			s.add(
				{ type: "editFollowing", date: s.at(7), patch: { amount: 750 } },
				"amount ₺750",
				"edit",
				"This and following occurrences (the note carries on)",
			);
			s.add(
				{ type: "deleteFollowing", date: s.at(10) },
				"and following cancelled",
				"delete",
				"Contract cancelled: the series ends before it",
			);
			s.add(
				{ type: "resume" },
				"Series resumed",
				"schedule",
				"Kept the contract after all",
			);
			return s.steps;
		},
	},
];

export const scenarioById = (id: string): Scenario | undefined =>
	SCENARIOS.find((s) => s.id === id);

export function scenarioFromHash(hash: string) {
	if (hash === "#sample") return SCENARIOS[0];
	if (hash.startsWith("#sample="))
		return scenarioById(hash.slice("#sample=".length));
	return undefined;
}
