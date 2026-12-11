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
	{ type: "unsupported" },
	{ type: "editOnly", date: "2026-01-01", moveTo: "2026-01-02" },
	{ type: "editFollowing", date: "2026-01-01", patch: { amount: {} } },
	{ type: "paid", date: "2026-01-32", paid: true },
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
