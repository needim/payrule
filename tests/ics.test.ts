import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	formatICS,
	type IcsOccurrence,
	PayruleError,
	parseICS,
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

describe("parseICS", () => {
	const file = (...lines: string[]) =>
		["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR", ""].join(
			"\r\n",
		);

	it("reads a repeating event with cancelled and edited occurrences", () => {
		const events = parseICS(
			file(
				"BEGIN:VTIMEZONE",
				"TZID:Europe/Istanbul",
				"BEGIN:STANDARD",
				"DTSTART:19700101T000000",
				"END:STANDARD",
				"END:VTIMEZONE",
				"BEGIN:VEVENT",
				"UID:rent@example.com",
				"SUMMARY:Rent\\, flat 3",
				"DESCRIPTION:Line one\\nLine two\\; with \\\\ and a long line that is",
				"  folded",
				"DTSTART;TZID=Europe/Istanbul:20260101T090000",
				"RRULE:FREQ=MONTHLY;COUNT=12",
				"EXDATE;TZID=Europe/Istanbul:20260301T090000,20260401T090000",
				"EXDATE;VALUE=DATE:20260301",
				"BEGIN:VALARM",
				"ACTION:DISPLAY",
				"DTSTART:20000101",
				"END:VALARM",
				'X-UNKNOWN;X-PARAM="a:b;c":value',
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:rent@example.com",
				"RECURRENCE-ID;TZID=Europe/Istanbul:20260501T090000",
				"DTSTART;TZID=Europe/Istanbul:20260504T090000",
				"SUMMARY:Rent (late)",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:rent@example.com",
				"RECURRENCE-ID;VALUE=DATE:20260201",
				"STATUS:CANCELLED",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:rent@example.com",
				"RECURRENCE-ID;VALUE=DATE:20260601",
				"DTSTART;VALUE=DATE:20260601",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:rent@example.com",
				"RECURRENCE-ID;VALUE=DATE:20260701",
				"SUMMARY:Only the title changed",
				"END:VEVENT",
			),
		);
		expect(events).toEqual([
			{
				uid: "rent@example.com",
				summary: "Rent, flat 3",
				description:
					"Line one\nLine two; with \\ and a long line that is folded",
				series: {
					start: "2026-01-01",
					rule: { freq: "monthly", count: 12, skip: "omit" },
					exceptions: [
						{ date: "2026-02-01", cancelled: true },
						{ date: "2026-03-01", cancelled: true },
						{ date: "2026-04-01", cancelled: true },
						{ date: "2026-05-01", moveTo: "2026-05-04" },
					],
				},
			},
		]);
		const rent = engine.compile(events[0]?.series as Series);
		expect(rent.between("2026-01-01", "2026-06-30").map((o) => o.date)).toEqual(
			["2026-01-01", "2026-05-04", "2026-06-01"],
		);
	});

	it("reads single events, leaves cancelled ones out, keeps lone edits", () => {
		const events = parseICS(
			file(
				"BEGIN:VEVENT",
				"DTSTART:20261231T230000Z",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:gone",
				"DTSTART;VALUE=DATE:20260105",
				"STATUS:CANCELLED",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:other",
				"RECURRENCE-ID;VALUE=DATE:20260110",
				"STATUS:CONFIRMED",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"RECURRENCE-ID;VALUE=DATE:20260111",
				"DTSTART;VALUE=DATE:20260112",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:gone",
				"RECURRENCE-ID;VALUE=DATE:20260112",
				"STATUS:CANCELLED",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:m",
				"DTSTART;VALUE=DATE:20260101",
				"RRULE:FREQ=WEEKLY",
				"END:VEVENT",
				"BEGIN:VEVENT",
				"UID:m",
				"RECURRENCE-ID;VALUE=DATE:20260108",
				"DTSTART;VALUE=DATE:20260109",
				"END:VEVENT",
				"END:VEVENT",
				":no name",
			).replace(/\r\n/g, "\n"),
		);
		expect(events).toEqual([
			{
				uid: null,
				summary: null,
				description: null,
				series: { start: "2026-12-31" },
			},
			{
				uid: "m",
				summary: null,
				description: null,
				series: {
					start: "2026-01-01",
					rule: { freq: "weekly", skip: "omit" },
					exceptions: [{ date: "2026-01-08", moveTo: "2026-01-09" }],
				},
			},
			{
				uid: "other",
				summary: null,
				description: null,
				series: { start: "2026-01-10" },
			},
			{
				uid: null,
				summary: null,
				description: null,
				series: { start: "2026-01-12" },
			},
		]);
		// What formatICS writes reads back as one event per occurrence.
		const written = formatICS(
			engine.between(
				[
					{
						key: "rent",
						series: { start: "2026-01-01", rule: { freq: "monthly" } },
					},
				],
				"2026-01-01",
				"2026-02-28",
			),
			{ summary: () => "Rent", stamp: "2026-01-01" },
		);
		expect(parseICS(written).map((e) => [e.uid, e.series.start])).toEqual([
			["rent-20260101@payrule", "2026-01-01"],
			["rent-20260201@payrule", "2026-02-01"],
		]);
	});

	it("refuses what it can't read", () => {
		const fails = (lines: string[], message: RegExp) =>
			expect(() =>
				parseICS(file("BEGIN:VEVENT", ...lines, "END:VEVENT")),
			).toThrow(message);
		expect(() => parseICS(3 as never)).toThrow(/must be a string/);
		fails(["UID:x", "SUMMARY:no start"], /An event without DTSTART \(x\)/);
		fails(["SUMMARY:no start"], /An event without DTSTART$/);
		fails(["DTSTART:2026"], /Invalid DTSTART in iCalendar: 2026/);
		fails(["DTSTART:20260230"], /Invalid DTSTART/);
		fails(["DTSTART:20260101", "EXDATE:x"], /Invalid EXDATE/);
		fails(["DTSTART:20260101", "RRULE:FREQ=HOURLY"], /HOURLY is not supported/);
		fails(["DTSTART:20260101", "RDATE:20260105"], /RDATE is not supported/);
		fails(["DTSTART:20260101", "EXRULE:FREQ=DAILY"], /EXRULE is not supported/);
		fails(
			["DTSTART:20260101", "RECURRENCE-ID;RANGE=THISANDFUTURE:20260101"],
			/RANGE is not supported/,
		);
		fails(["DTSTART"], /Invalid iCalendar line: DTSTART/);
	});
});

describe("parseICS time zones and errors", () => {
	const file = (...lines: string[]) =>
		["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"].join("\r\n");
	const event = (...lines: string[]) => [
		"BEGIN:VEVENT",
		...lines,
		"END:VEVENT",
	];
	const until = (start: string, rrule: string) =>
		parseICS(file(...event("UID:x", start, `RRULE:${rrule}`)))[0]?.series.rule
			?.until;

	it("reads a UTC UNTIL as the day it is where the event is", () => {
		const ny = "DTSTART;TZID=America/New_York:20260201T090000";
		// Google writes the end of the last day, in UTC: 23:59:59 in New York on the 28th.
		expect(until(ny, "FREQ=DAILY;UNTIL=20260301T045959Z")).toBe("2026-02-28");
		// 08:00 on 1 March in New York: before the event's 09:00, so 1 March's isn't in.
		expect(until(ny, "FREQ=DAILY;UNTIL=20260301T130000Z")).toBe("2026-02-28");
		expect(until(ny, "FREQ=DAILY;UNTIL=20260301T140000Z")).toBe("2026-03-01");
		// East of UTC the date moves the other way.
		expect(
			until(
				"DTSTART;TZID=Europe/Istanbul:20260201T010000",
				"FREQ=DAILY;UNTIL=20260228T225959Z",
			),
		).toBe("2026-03-01");
		// Floating and UTC events compare the times as written.
		expect(
			until("DTSTART:20260201T090000", "FREQ=DAILY;UNTIL=20260301T080000"),
		).toBe("2026-02-28");
		expect(
			until("DTSTART:20260201T090000Z", "FREQ=DAILY;UNTIL=20260301T100000Z"),
		).toBe("2026-03-01");
		// All-day events and date-only ends: the date.
		expect(
			until("DTSTART;VALUE=DATE:20260201", "FREQ=DAILY;UNTIL=20260301T000000Z"),
		).toBe("2026-03-01");
		expect(until("DTSTART:20260201T090000", "FREQ=DAILY;UNTIL=20260301")).toBe(
			"2026-03-01",
		);
		expect(
			until("DTSTART:20260201T090000", "FREQ=DAILY;COUNT=2"),
		).toBeUndefined();
	});

	it("cancels and edits by the event's own day", () => {
		const [rent] = parseICS(
			file(
				...event(
					"UID:x",
					"DTSTART;TZID=America/New_York:20260201T200000",
					"RRULE:FREQ=DAILY;COUNT=5",
					// 20:00 on 1 February in New York.
					"EXDATE:20260202T010000Z",
				),
				...event(
					"UID:x",
					"RECURRENCE-ID:20260203T010000Z",
					"DTSTART;TZID=America/New_York:20260203T200000",
				),
			),
		);
		expect(rent?.series.exceptions).toEqual([
			{ date: "2026-02-01", cancelled: true },
			{ date: "2026-02-02", moveTo: "2026-02-03" },
		]);
	});

	it("leaves out a cancelled event's edits", () => {
		expect(
			parseICS(
				file(
					...event(
						"UID:x",
						"DTSTART:20260101",
						"RRULE:FREQ=DAILY",
						"STATUS:CANCELLED",
					),
					...event("UID:x", "RECURRENCE-ID:20260105", "DTSTART:20260106"),
					// A cancelled edit of an event the file doesn't have: nothing to show.
					...event("UID:y", "RECURRENCE-ID:20260105", "STATUS:CANCELLED"),
				),
			),
		).toEqual([]);
	});

	it("throws for an event it can't read, or reports it and reads on", () => {
		const bad = file(
			...event("UID:a", "DTSTART:20260101", "RRULE:FREQ=HOURLY"),
			...event("UID:b", "DTSTART:20260101"),
			...event("UID:b", "DTSTART:20260102"),
			...event(
				"UID:c",
				"DTSTART;TZID=Nowhere/Else:20260101T090000",
				"EXDATE:20260102T090000Z",
			),
			...event(
				"UID:d",
				"RECURRENCE-ID:20260101T090000Z",
				"DTSTART;TZID=Mars/Base:20260101T090000",
			),
			...event("UID:e", "DTSTART:20260101", "RDATE:20260105"),
			...event("UID:f", "RECURRENCE-ID:20260101"),
			":no name",
			"no colon",
			"BEGIN:VEVENT",
			"UID:g",
			"DTSTART:20260101",
		);
		expect(() => parseICS(bad)).toThrow("Invalid iCalendar line: no colon");
		const errors: [string | null, string][] = [];
		const events = parseICS(bad, {
			onError: (error, uid) => errors.push([uid, error.message]),
		});
		expect(events.map((e) => [e.uid, e.series.start])).toEqual([
			["b", "2026-01-01"],
			["f", "2026-01-01"],
		]);
		expect(errors).toEqual([
			[null, "Invalid iCalendar line: no colon"],
			["g", "A VEVENT without END (g)"],
			["a", "RRULE frequency HOURLY is not supported: daily is the smallest"],
			["b", "Two events with UID b"],
			["c", "Unknown time zone in iCalendar: Nowhere/Else"],
			["d", "Unknown time zone in iCalendar: Mars/Base"],
			["e", "RDATE is not supported: PayRule's dates come from one rule"],
		]);
		expect(() =>
			parseICS(file("BEGIN:VEVENT", "UID:g", "DTSTART:20260101")),
		).toThrow("A VEVENT without END (g)");
		expect(() => parseICS(file("BEGIN:VEVENT", "DTSTART:20260101"))).toThrow(
			/^A VEVENT without END$/,
		);
	});
});
