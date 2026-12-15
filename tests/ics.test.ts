import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	formatICS,
	type IcsOccurrence,
	PayruleError,
	type Series,
	utcDateAdapter,
} from "../src";

const engine = createEngine({
	calendars: { default: { holidays: ["2027-01-01"] } },
});

const rent: Series<string, { name: string; amount: number }> = {
	start: "2026-12-31",
	rule: { freq: "monthly" },
	until: "2027-02-28",
	payment: { roll: "following" },
	exceptions: [{ date: "2027-02-28", cancelled: true }],
};

const occurrences = engine.between(
	[{ key: "rent", series: rent }],
	"2026-12-01",
	"2027-03-31",
	{ includeCancelled: true },
);

const lines = (ics: string) => ics.split("\r\n");

describe("formatICS", () => {
	it("writes one all-day event per occurrence, on its due date", () => {
		const ics = formatICS(occurrences, {
			summary: () => "Rent",
			stamp: "2026-12-11",
		});
		expect(ics.endsWith("\r\n")).toBe(true);
		expect(lines(ics)).toEqual([
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"PRODID:-//PayRule//payrule//EN",
			"CALSCALE:GREGORIAN",
			"BEGIN:VEVENT",
			"UID:rent-20261231@payrule",
			"DTSTAMP:20261211T000000Z",
			// 31 December is a Thursday: due that day.
			"DTSTART;VALUE=DATE:20261231",
			"DTEND;VALUE=DATE:20270101",
			"SUMMARY:Rent",
			"TRANSP:TRANSPARENT",
			"END:VEVENT",
			"BEGIN:VEVENT",
			"UID:rent-20270131@payrule",
			"DTSTAMP:20261211T000000Z",
			// The 31st is a Sunday: due Monday 1 February.
			"DTSTART;VALUE=DATE:20270201",
			"DTEND;VALUE=DATE:20270202",
			"SUMMARY:Rent",
			"TRANSP:TRANSPARENT",
			"END:VEVENT",
			"BEGIN:VEVENT",
			// February has no 31st: the rule gives the 28th, a Sunday, and that's the key.
			"UID:rent-20270228@payrule",
			"DTSTAMP:20261211T000000Z",
			"DTSTART;VALUE=DATE:20270301",
			"DTEND;VALUE=DATE:20270302",
			"SUMMARY:Rent",
			"TRANSP:TRANSPARENT",
			"STATUS:CANCELLED",
			"END:VEVENT",
			"END:VCALENDAR",
			"",
		]);
	});

	it("puts events on the date, or over the days from the date to the due date", () => {
		const events = (on: "date" | "span") =>
			lines(
				formatICS(occurrences, {
					summary: () => "Rent",
					stamp: "2026-12-11",
					on,
				}),
			).filter((line) => line.startsWith("DT") && !line.startsWith("DTSTAMP"));
		expect(events("date")).toEqual([
			"DTSTART;VALUE=DATE:20261231",
			"DTEND;VALUE=DATE:20270101",
			"DTSTART;VALUE=DATE:20270131",
			"DTEND;VALUE=DATE:20270201",
			"DTSTART;VALUE=DATE:20270228",
			"DTEND;VALUE=DATE:20270301",
		]);
		expect(events("span")).toEqual([
			"DTSTART;VALUE=DATE:20261231",
			"DTEND;VALUE=DATE:20270101",
			"DTSTART;VALUE=DATE:20270131",
			"DTEND;VALUE=DATE:20270202",
			"DTSTART;VALUE=DATE:20270228",
			"DTEND;VALUE=DATE:20270302",
		]);
	});

	it("spans from the earlier day when the due date comes first", () => {
		const early = engine.compile({
			start: "2027-01-31",
			payment: { roll: "preceding" },
		});
		const ics = formatICS(
			early.between("2027-01-01", "2027-01-31").map((o) => ({ ...o, key: 1 })),
			{ summary: () => "Card", stamp: "2027-01-01", on: "span" },
		);
		// The 31st is a Sunday: due Friday the 29th, so the event runs Friday to Sunday.
		expect(lines(ics)).toContain("DTSTART;VALUE=DATE:20270129");
		expect(lines(ics)).toContain("DTEND;VALUE=DATE:20270201");
		expect(lines(ics)).toContain("UID:1-20270131@payrule");
	});

	it("refuses an unknown date option instead of writing a multi-day span", () => {
		expect(() =>
			formatICS(occurrences, {
				summary: () => "Rent",
				stamp: "2026-12-11",
				on: "due" as never,
			}),
		).toThrow(new PayruleError("on must be dueDate, date or span"));
	});

	it("rejects malformed UID components before converting them to text", () => {
		const options = { summary: () => "Rent", stamp: "2026-12-11" };
		const rows = occurrences.slice(0, 1);
		expect(() => formatICS(rows, { ...options, domain: {} as never })).toThrow(
			new PayruleError("domain must be a string"),
		);
		expect(() =>
			formatICS(
				rows.map((row) => ({ ...row, key: {} as never })),
				options,
			),
		).toThrow(new PayruleError("key must be a string or number"));
	});

	it("refuses a text flag that would cancel an active event", () => {
		const rows = occurrences.map((row) => ({
			...row,
			cancelled: "false" as never,
		}));
		expect(() =>
			formatICS(rows, { summary: () => "Rent", stamp: "2026-12-11" }),
		).toThrow(new PayruleError("cancelled must be true or false"));
	});

	it("reports invalid text options and callback results as calendar errors", () => {
		const options = { summary: () => "Rent", stamp: "2026-12-11" };
		expect(() =>
			formatICS([], { ...options, summary: "Rent" as never }),
		).toThrow(new PayruleError("summary must be a function"));
		expect(() =>
			formatICS([], { ...options, description: "Rent" as never }),
		).toThrow(new PayruleError("description must be a function"));
		expect(() => formatICS([], { ...options, name: 3 as never })).toThrow(
			new PayruleError("X-WR-CALNAME must be a string"),
		);
		expect(() =>
			formatICS(occurrences, { ...options, summary: () => undefined as never }),
		).toThrow(new PayruleError("SUMMARY must be a string"));
		expect(() =>
			formatICS(occurrences, { ...options, description: () => 1 as never }),
		).toThrow(new PayruleError("DESCRIPTION must be a string"));
	});

	it("keys events by original date, so a moved payment keeps its UID", () => {
		const moved = engine.editOccurrence(rent, "2027-01-31", {
			moveTo: "2027-01-25",
		});
		const uids = (series: typeof rent) =>
			lines(
				formatICS(
					engine.between([{ key: "rent", series }], "2026-12-01", "2027-03-31"),
					{ summary: () => "Rent", stamp: "2026-12-11" },
				),
			).filter((line) => line.startsWith("UID:"));
		expect(uids(moved)).toEqual(uids(rent));
	});

	it.each([
		[1, "1"],
		["a\rb", "a\nb"],
		["a\r\nb", "a\nb"],
		// Cutting a key in the middle of an emoji leaves a surrogate that
		// the UTF-8 writer encodes as a replacement character.
		["item-🏠".slice(0, -1), "item-\uFFFD"],
		["rent\u0000paid", "rent\uFFFDpaid"],
		["rent", "rent"],
	] as const)(
		"rejects keys %j and %j that write the same event UID",
		(a, b) => {
			const start = "2027-01-31";
			const rows = engine.between<string | number>(
				[
					{ key: a, series: { start, payment: { roll: "following" } } },
					{
						key: b,
						series: {
							start,
							exceptions: [
								{ date: start, moveTo: "2027-01-25", cancelled: true },
							],
						},
					},
				],
				"2027-01-01",
				"2027-02-01",
				{ by: "dueDate", includeCancelled: true },
			);
			expect(rows.map((o) => o.dueDate)).toEqual(["2027-01-25", "2027-02-01"]);
			const write = () => formatICS(rows, { summary: () => "", stamp: start });
			expect(write).toThrow(PayruleError);
			expect(write).toThrow(/Duplicate iCalendar UID .*?-20270131@payrule/);
		},
	);

	it("keeps distinct escaped UIDs across overlapping exports and tied due dates", () => {
		const keys = ["a\nb", "a\\nb", 1, "s:1"];
		const entries = keys.map((key) => ({ key, series: rent }));
		const uids = (from: string) =>
			lines(
				formatICS(
					engine.between(entries, from, "2027-02-01", { by: "dueDate" }),
					{ summary: () => "", stamp: "2026-12-11" },
				),
			).filter((line) => line.startsWith("UID:"));
		const expected = [
			"UID:a\\nb-20270131@payrule",
			"UID:a\\\\nb-20270131@payrule",
			"UID:1-20270131@payrule",
			"UID:s:1-20270131@payrule",
		];
		expect(uids("2027-02-01")).toEqual(expected);
		expect(uids("2026-12-01")).toEqual([
			...expected.map((uid) => uid.replace("20270131", "20261231")),
			...expected,
		]);
	});

	it("writes the patch through summary and description, escaped", () => {
		const ics = formatICS(
			[
				{
					key: "a;b",
					originalDate: "2027-01-05",
					date: "2027-01-05",
					dueDate: "2027-01-05",
					patch: {
						name: "Rent, flat\\2",
						note: "line one\nline two;\r\nthree",
					},
					moved: false,
					cancelled: false,
				},
			],
			{
				summary: (o) => o.patch?.name ?? "",
				description: (o) => o.patch?.note,
				stamp: "2027-01-01",
				domain: "example.com",
				name: "Bills, 2027",
			},
		);
		expect(lines(ics)).toContain("X-WR-CALNAME:Bills\\, 2027");
		expect(lines(ics)).toContain("UID:a\\;b-20270105@example.com");
		expect(lines(ics)).toContain("SUMMARY:Rent\\, flat\\\\2");
		expect(lines(ics)).toContain("DESCRIPTION:line one\\nline two\\;\\nthree");
	});

	it("leaves out a description that is null", () => {
		const ics = formatICS(occurrences, {
			summary: () => "Rent",
			description: () => null,
			stamp: "2026-12-11",
		});
		expect(ics).not.toContain("DESCRIPTION");
	});

	it("replaces disallowed ASCII controls in text while preserving tabs and escaped line breaks", () => {
		const ics = formatICS(occurrences.slice(0, 1), {
			name: "Bills\u0000",
			domain: "a\u007Fb",
			summary: () => "Rent\tpaid\b\f",
			description: () => "A\u000BB\r\nC\u001FD",
			stamp: "2026-12-11",
		});
		expect(lines(ics)).toContain("X-WR-CALNAME:Bills\uFFFD");
		expect(lines(ics)).toContain("UID:rent-20261231@a\uFFFDb");
		expect(lines(ics)).toContain("SUMMARY:Rent\tpaid\uFFFD\uFFFD");
		expect(lines(ics)).toContain("DESCRIPTION:A\uFFFDB\\nC\uFFFDD");
	});

	it("keeps a summary of exactly 75 UTF-8 octets on one line", () => {
		// The field prefix takes eight octets and the lira sign takes three.
		const summary = "x".repeat(64) + "₺";
		const ics = formatICS(occurrences.slice(0, 1), {
			summary: () => summary,
			stamp: "2026-12-11",
		});
		expect(lines(ics)).toContain(`SUMMARY:${summary}`);
	});

	it.each([
		["\u0080", 2],
		["\u0800", 3],
		["\u{10000}", 4],
	] as const)(
		"folds exactly before the first character of a wider UTF-8 range (%s)",
		(char, bytes) => {
			const prefix = "x".repeat(76 - "SUMMARY:".length - bytes);
			const text = formatICS(occurrences.slice(0, 1), {
				summary: () => prefix + char,
				stamp: "2026-12-11",
			});
			expect(text).toContain("SUMMARY:" + prefix + "\r\n " + char + "\r\n");
		},
	);

	it("folds long lines at 75 octets without splitting a character", () => {
		const summary = `Kira ödemesi ${"ş".repeat(40)} 25.000 ₺ 🏠${"x".repeat(60)}`;
		const ics = formatICS(occurrences.slice(0, 1), {
			summary: () => summary,
			stamp: "2026-12-11",
		});
		const physical = lines(ics);
		const start = physical.findIndex((line) => line.startsWith("SUMMARY:"));
		const folded = [physical[start] as string];
		for (const line of physical.slice(start + 1)) {
			if (!line.startsWith(" ")) break;
			folded.push(line);
		}
		expect(folded.length).toBeGreaterThan(2);
		for (const line of folded) {
			expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
		}
		// Unfolding (dropping each CRLF and the space after it) gives the line back.
		expect(
			folded.map((line, i) => (i === 0 ? line : line.slice(1))).join(""),
		).toBe(`SUMMARY:${summary}`);
	});

	it("reads dates through an adapter", () => {
		const utc = createEngine({ adapter: utcDateAdapter });
		const series = utc.compile({
			start: new Date(Date.UTC(2027, 4, 1)),
			payment: { roll: "following" },
		});
		const ics = formatICS(
			series
				.between(
					new Date(Date.UTC(2027, 0, 1)),
					new Date(Date.UTC(2027, 11, 31)),
				)
				.map((o) => ({ ...o, key: "x" })),
			{
				summary: () => "Once",
				stamp: new Date(Date.UTC(2027, 0, 2)),
				adapter: utcDateAdapter,
			},
		);
		expect(lines(ics)).toContain("DTSTAMP:20270102T000000Z");
		expect(lines(ics)).toContain("DTSTART;VALUE=DATE:20270503");
		expect(lines(ics)).toContain("UID:x-20270501@payrule");
	});

	it("writes a calendar without events", () => {
		expect(formatICS([], { summary: () => "", stamp: "2027-01-01" })).toBe(
			"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//PayRule//payrule//EN\r\nCALSCALE:GREGORIAN\r\nEND:VCALENDAR\r\n",
		);
	});

	it.each(["0000", "9999"])("writes four-digit dates in year %s", (year) => {
		const start = `${year}-01-15`;
		const rows = engine.between(
			[{ key: "rent", series: { start } }],
			start,
			start,
		);
		const ics = formatICS(rows, { summary: () => "Rent", stamp: "2026-12-11" });
		expect(lines(ics)).toContain(`DTSTART;VALUE=DATE:${year}0115`);
		expect(lines(ics)).toContain(`DTEND;VALUE=DATE:${year}0116`);
	});

	it("uses a duration when an exclusive end would need a fifth year digit", () => {
		const start = "9999-12-29";
		const stamp = "9999-12-31";
		const series = { start, payment: { grace: 2 } };
		const rows = engine.between([{ key: "rent", series }], start, stamp);
		for (const [on, first, days] of [
			["dueDate", "99991231", 1],
			["span", "99991229", 3],
		] as const) {
			const event = lines(
				formatICS(rows, { summary: () => "Rent", stamp, on }),
			);
			expect(event).toContain("UID:rent-99991229@payrule");
			expect(event).toContain(`DTSTART;VALUE=DATE:${first}`);
			expect(event).toContain(`DURATION:P${days}D`);
			expect(event.some((line) => line.startsWith("DTEND"))).toBe(false);
		}
	});

	it("throws on a date it can't read or write", () => {
		const one = (
			dates: Partial<IcsOccurrence<string>>,
		): IcsOccurrence<string>[] => [
			{
				key: "k",
				originalDate: "2027-01-01",
				date: "2027-01-01",
				dueDate: "2027-01-01",
				patch: undefined,
				moved: false,
				cancelled: false,
				...dates,
			},
		];
		const format = (
			dates: Partial<IcsOccurrence<string>>,
			stamp = "2027-01-01",
		) => formatICS(one(dates), { summary: () => "", stamp });
		expect(() => format({}, "2027-02-30")).toThrow(
			new PayruleError("Invalid stamp: 2027-02-30"),
		);
		expect(() => format({ date: "nope" })).toThrow("Invalid date: nope");
		expect(() => format({ dueDate: "" })).toThrow("Invalid dueDate: ");
		expect(() => format({ originalDate: "x" })).toThrow(
			"Invalid originalDate: x",
		);
		expect(() => format({ date: "+010000-01-01" })).not.toThrow();
		expect(() => format({ dueDate: "+010000-01-01" })).toThrow(
			"iCalendar dates need a year from 0 to 9999, got 10000",
		);
		expect(() => format({ dueDate: "-000001-12-31" })).toThrow(
			"iCalendar dates need a year from 0 to 9999, got -1",
		);
		// An adapter whose parts aren't a date.
		expect(() =>
			formatICS(one({}), {
				summary: () => "",
				stamp: "2027-01-01",
				adapter: {
					toParts: () => ({ year: 2027, month: 13, day: 1 }),
					fromParts: () => "",
				},
			}),
		).toThrow("Invalid stamp: 2027-01-01");
	});
});
