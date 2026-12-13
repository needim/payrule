import { expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { SCENARIOS } from "./scenarios";
import { decodeShared, encodeShared, type Shared } from "./share";

const sample: Shared = {
	steps: [{ op: { type: "create" }, text: "Created", tone: "create" }],
	selected: 0,
	weekendDays: [6, 7],
	useHolidays: true,
};

// Early links were base64-encoded JSON without compression or an entry ID.
const plain = (input: unknown) =>
	`#s=${Buffer.from(JSON.stringify(input)).toString("base64url")}`;

it("keeps plain links without an ID and compressed stories with their original steps", async () => {
	expect(await decodeShared(plain(sample))).toEqual(sample);
	for (const scenario of SCENARIOS) {
		const steps = scenario.build(createEngine());
		const story = { ...sample, steps, selected: steps.length - 1 };
		expect(await decodeShared(await encodeShared(story))).toEqual(story);
	}
});

it("falls back before a broken calendar can reach the ledger", async () => {
	expect(
		await decodeShared(plain({ ...sample, today: "2026-02-29" })),
	).toBeNull();
	expect(
		await decodeShared(
			await encodeShared({ ...sample, weekendDays: [1, 2, 3, 4, 5, 6, 7] }),
		),
	).toBeNull();
});

it.each([
	{ view: "forecast" },
	{ limit: "30" },
	{ limit: 0 },
	{ limit: 18.5 },
	{ flowKeys: "rent" },
	{ flowKeys: ["rent", 3] },
])("rejects malformed ledger settings %j", async (settings) => {
	expect(await decodeShared(plain({ ...sample, ...settings }))).toBeNull();
});

it("restores an expanded ledger without trusting an arbitrary row count from the URL", async () => {
	const expanded = { ...sample, limit: 30 };
	expect(await decodeShared(await encodeShared(expanded))).toEqual(expanded);
	expect(
		(await decodeShared(plain({ ...sample, limit: 1_000_000 })))?.limit,
	).toBe(1_002);
});

it.each([
	{ end: "once", rule: null, valid: true },
	{ end: "never", rule: { freq: "monthly" }, valid: true },
	{ end: "once", rule: { freq: "monthly" }, valid: false },
	{ end: "never", rule: null, valid: false },
	{ end: "never", rule: { freq: "monthly", count: 3 }, valid: false },
	{
		end: "never",
		rule: { freq: "monthly", until: "2027-01-01" },
		valid: false,
	},
	{ end: "invalid", rule: null, valid: false },
])(
	"checks a schedule's explicit end against its rule %j",
	async ({ end, rule, valid }) => {
		const date = "2026-01-01";
		const op = { type: "scheduleFrom", date, start: date, rule, end };
		const steps = [
			...sample.steps,
			{ op, text: "Rescheduled", tone: "schedule" },
		];
		const story = { ...sample, steps, selected: 1 };
		expect(await decodeShared(plain(story))).toEqual(valid ? story : null);
	},
);

it.each([
	{ type: "unsupported" },
	{ type: "editOnly", date: "2026-01-01", moveTo: "2026-01-02" },
	{ type: "editFollowing", date: "2026-01-01", patch: { amount: {} } },
	{ type: "paid", date: "2026-01-32", paid: true },
	{ type: "setPayment" },
	{ type: "setPayment", fields: ["unknown"], payment: null },
	{ type: "setPayment", fields: "roll", payment: null },
	{ type: "paid", date: "2026-01-01", paid: true, fields: [] },
	{ type: "setPayment", payment: { grace: -1 } },
	{ type: "setPayment", date: "2026-02-29", payment: null },
	{ type: "setSchedule", start: "2026-01-01", rule: null, change: "end" },
	{
		type: "setSchedule",
		start: "2026-01-01",
		rule: { freq: "weekly", until: "2025-12-31" },
		fields: ["start"],
	},
	{
		type: "scheduleFrom",
		date: "2026-01-01",
		start: "2026-01-01",
		rule: { freq: "monthly" },
		change: "unknown",
	},
	{
		type: "setSchedule",
		start: "2026-02-01",
		rule: { freq: "weekly", interval: -1 },
	},
])("rejects an unreadable $type operation", async (op) => {
	const steps = [...sample.steps, { op, text: "Bad edit", tone: "edit" }];
	expect(await decodeShared(plain({ ...sample, steps }))).toBeNull();
});

it("rejects an incomplete entry before a story renders it", async () => {
	const steps = [
		{
			op: { type: "create", entry: { series: { start: "2026-01-01" } } },
			text: "Bad entry",
			tone: "create",
		},
	];
	expect(await decodeShared(plain({ ...sample, steps }))).toBeNull();
});

it.each([
	{ replacements: [] },
	{ replacements: { "2026-01-01": "missing" } },
	{ replacements: { "2026-02-29": "2026-01-01" } },
])(
	"rejects a malformed postponed payment identity %j",
	async ({ replacements }) => {
		const paid = {
			text: "Paid",
			tone: "paid",
			op: { type: "paid", date: "2026-01-01", paid: true },
			replacements,
		};
		const data = plain({
			...sample,
			steps: [...sample.steps, paid],
			selected: 1,
		});
		expect(await decodeShared(data)).toBeNull();
	},
);
