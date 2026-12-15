import { describe, expect, it } from "vite-plus/test";

import { createEngine, parseRRule, formatRRule, type Rule } from "../src";

const engine = createEngine();

describe("RRULE", () => {
	it("reads the parts PayRule has", () => {
		expect(
			parseRRule(
				"RRULE:FREQ=MONTHLY;INTERVAL=3;BYDAY=-1FR,+2tu;UNTIL=20261231T235959Z",
			),
		).toEqual({
			freq: "monthly",
			interval: 3,
			byWeekday: ["-1FR", "2TU"],
			until: "2026-12-31",
			skip: "omit",
		});
		expect(
			parseRRule(
				" freq=yearly;bymonth=3,9;bymonthday=-1;bysetpos=1;count=10;wkst=MO;rscale=gregorian;skip=forward; ",
			),
		).toEqual({
			freq: "yearly",
			byMonth: [3, 9],
			byMonthDay: [-1],
			bySetPos: [1],
			count: 10,
			skip: "forward",
		});
		expect(parseRRule("FREQ=DAILY;UNTIL=20260131")).toEqual({
			freq: "daily",
			until: "2026-01-31",
			skip: "omit",
		});
	});

	it("unfolds calendar lines even inside a name or a value", () => {
		const source =
			"RRULE:FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR;BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12;B\r\n YSETPOS=-1;COUNT=3";
		const rule = parseRRule(source);
		const start = "2026-01-01";
		expect([...engine.compile({ start, rule }).originals()]).toEqual([
			"2026-12-31",
			"2027-12-31",
			"2028-12-29",
		]);
		expect(parseRRule("FREQ=MONTHLY;UNTIL=2026\r\n\t1231")).toEqual({
			freq: "monthly",
			until: "2026-12-31",
			skip: "omit",
		});
		expect(() => parseRRule("FREQ=MONTHLY;UNTIL=2026\r\n1231")).toThrow(
			"Invalid UNTIL",
		);
	});

	it("refuses what it can't keep the meaning of", () => {
		const bad: [string, string][] = [
			// Unicode uppercasing would turn these into DAILY, -1SA and WKST.
			["FREQ=DAıLY", "Invalid RRULE part: FREQ=DAıLY"],
			["FREQ=MONTHLY;BYDAY=-1ſA", "Invalid RRULE part: BYDAY=-1ſA"],
			["FREQ=WEEKLY;WKﬆ=SU", "Invalid RRULE part: WKﬆ=SU"],
			[
				"FREQ=HOURLY",
				"RRULE frequency HOURLY is not supported: daily is the smallest",
			],
			["FREQ=WEEKLY;BYYEARDAY=1", "RRULE part BYYEARDAY is not supported"],
			["FREQ=MONTHLY;X=1", "RRULE part X is not supported"],
			["FREQ=MONTHLY;=1", "Invalid RRULE part: =1"],
			[
				"FREQ=WEEKLY;WKST=XX",
				'Invalid RRULE: weekStart must be a weekday code (MO … SU), got "XX"',
			],
			[
				"FREQ=MONTHLY;RSCALE=HEBREW",
				"RRULE calendar HEBREW is not supported: only GREGORIAN",
			],
			["FREQ=MONTHLY;SKIP=SIDEWAYS", "Invalid SKIP in RRULE: SIDEWAYS"],
			["FREQ=MONTHLY;UNTIL=tomorrow", "Invalid UNTIL in RRULE: TOMORROW"],
			["FREQ=MONTHLY;UNTIL=20261340", "Invalid UNTIL in RRULE: 20261340"],
			["FREQ=MONTHLY;UNTIL=20261231T240000Z", "Invalid UNTIL in RRULE"],
			["FREQ=MONTHLY;UNTIL=20261231T016000", "Invalid UNTIL in RRULE"],
			["FREQ=MONTHLY;UNTIL=20261231T000061", "Invalid UNTIL in RRULE"],
			["FREQ=YEARLY;freq=DAILY", "Duplicate RRULE part: FREQ"],
			["FREQ=DAILY;COUNT=3;COUNT=9", "Duplicate RRULE part: COUNT"],
			["FREQ=MONTHLY;BYSETPOS=2", "bySetPos picks from one day"],
			[
				"FREQ=MONTHLY;BYDAY=+MO,+-1FR",
				"byWeekday has invalid values: +MO, +-1FR",
			],
			["FREQ=MONTHLY;COUNT=2,12", "Invalid COUNT in RRULE: 2,12"],
			["FREQ=MONTHLY;INTERVAL=2,3", "Invalid INTERVAL in RRULE: 2,3"],
			["FREQ=MONTHLY;BYMONTHDAY=1,x", "Invalid BYMONTHDAY in RRULE: X"],
			["FREQ=MONTHLY;INTERVAL", "Invalid RRULE part: INTERVAL"],
			["FREQ=MONTHLY;COUNT=", "Invalid RRULE part: COUNT="],
			["INTERVAL=2", "An RRULE needs FREQ"],
			[
				"FREQ=WEEKLY;BYDAY=XX",
				"Invalid RRULE: byWeekday has invalid values: XX",
			],
			[
				"FREQ=DAILY;COUNT=2;UNTIL=20260101",
				"Invalid RRULE: count and until cannot both be set",
			],
		];
		for (const [text, message] of bad)
			expect(() => parseRRule(text)).toThrow(message);
		expect(() => parseRRule(7 as never)).toThrow("An RRULE must be a string");
	});

	it("preserves a redundant first or last position on the default day", () => {
		for (const pos of ["1", "-1", "2,-1"]) {
			const rule = parseRRule(`FREQ=MONTHLY;BYSETPOS=${pos};COUNT=2`);
			expect(formatRRule(rule)).toBe("FREQ=MONTHLY;COUNT=2");
			expect([
				...engine.compile({ start: "2026-01-31", rule }).originals(),
			]).toEqual(["2026-01-31", "2026-03-31"]);
		}
	});

	it("writes a rule so that it means the same", () => {
		expect(formatRRule({ freq: "monthly", byMonthDay: [31] })).toBe(
			"RSCALE=GREGORIAN;FREQ=MONTHLY;BYMONTHDAY=31;SKIP=BACKWARD",
		);
		expect(
			formatRRule({
				freq: "weekly",
				interval: 2,
				byWeekday: ["MO", "TH"],
				skip: "omit",
				count: 10,
			}),
		).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=10");
		expect(
			formatRRule({
				freq: "yearly",
				interval: 1,
				byMonth: [3],
				bySetPos: [-1],
				byWeekday: ["FR"],
				until: "2030-12-31",
				skip: "forward",
			}),
		).toBe("FREQ=YEARLY;BYMONTH=3;BYDAY=FR;BYSETPOS=-1;UNTIL=20301231");
	});

	it("writes signed positive weekdays consistently on the first export and after import", () => {
		const rule: Rule = {
			freq: "monthly",
			byWeekday: ["+1MO", "-1FR"],
			count: 2,
		};
		const text = formatRRule(rule);
		expect(text).toBe("FREQ=MONTHLY;BYDAY=1MO,-1FR;COUNT=2");
		const back = parseRRule(text);
		expect(formatRRule(back)).toBe(text);
		expect([
			...engine.compile({ start: "2026-01-01", rule: back }).originals(),
		]).toEqual(["2026-01-05", "2026-01-30"]);
	});

	it("selects positions in the whole first week before filtering on the start", () => {
		const start = "2024-07-30";
		const rule = parseRRule("FREQ=WEEKLY;BYDAY=MO,TH;BYSETPOS=1;WKST=MO");
		// Monday already passed. Thursday cannot become the first weekday of that week.
		expect(
			engine
				.compile({ start, rule })
				.between(start, "2024-08-15")
				.map((o) => o.date),
		).toEqual(["2024-08-05", "2024-08-12"]);
	});

	it("writes skip only where a day can be missing", () => {
		const plain: Rule[] = [
			{ freq: "weekly", byWeekday: ["FR"] },
			{ freq: "daily" },
			{ freq: "monthly", byMonthDay: [1, -28] },
			{ freq: "monthly", byWeekday: ["1MO"] },
		];
		for (const rule of plain) expect(formatRRule(rule)).not.toContain("SKIP");
		const needed: Rule[] = [
			{ freq: "monthly" }, // the start's day: it can be the 31st
			{ freq: "yearly" }, // or 29 February
			{ freq: "daily", byMonthDay: [30] },
			{ freq: "monthly", byMonthDay: [-29] },
		];
		for (const rule of needed)
			expect(formatRRule(rule)).toMatch(/^RSCALE=GREGORIAN;.*;SKIP=BACKWARD$/);
		expect(formatRRule({ freq: "monthly", skip: "omit" })).toBe("FREQ=MONTHLY");
	});

	it("refuses rules RRULE can't say", () => {
		expect(() =>
			formatRRule({ freq: "monthly", byDayType: "businessDay" }),
		).toThrow("byDayType has no RRULE form: it follows a business calendar");
		expect(() =>
			formatRRule({ freq: "yearly", bySetPos: [1], setPosScope: "month" }),
		).toThrow('setPosScope "month" has no RRULE form');
		expect(() => formatRRule({ freq: "monthly", interval: 0 })).toThrow(
			"Invalid rule: interval must be a positive integer, got 0",
		);
		expect(() => formatRRule({ freq: "monthly", until: "soon" })).toThrow(
			"Invalid until: soon",
		);
		expect(() => formatRRule({ freq: "monthly", until: "2026-02-30" })).toThrow(
			"Invalid until: 2026-02-30",
		);
	});

	it("a rule written and read back gives the same dates", () => {
		const rules: Rule[] = [
			{ freq: "monthly", byMonthDay: [31] },
			{ freq: "monthly", byMonthDay: [31], skip: "forward" },
			{ freq: "monthly", byMonthDay: [30, 31], skip: "omit" },
			{ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"] },
			{ freq: "monthly", byWeekday: ["-1FR"], count: 7 },
			{
				freq: "yearly",
				byMonth: [3, 9],
				byMonthDay: [15],
				until: "2028-12-31",
			},
			{ freq: "daily", interval: 10 },
		];
		for (const rule of rules) {
			const back = parseRRule(formatRRule(rule));
			const dates = (r: Rule) =>
				engine
					.compile({ start: "2026-01-31", rule: r })
					.between("2026-01-01", "2029-12-31")
					.map((o) => o.date);
			expect(dates(back)).toEqual(dates(rule));
		}
	});
});

it("rejects trailing garbage in an RRULE end date", () => {
	expect(() =>
		formatRRule({ freq: "daily", until: { toString: null } as never }),
	).toThrow(/Invalid until/);
	expect(() =>
		formatRRule({ freq: "daily", until: "2026-01-01oops" }),
	).toThrow();
	expect(() =>
		formatRRule({ freq: "daily", until: "2026-01-01Tgarbage" }),
	).toThrow("Invalid until: 2026-01-01Tgarbage");
	expect(() => formatRRule({ freq: "daily", until: "+010000-01-01" })).toThrow(
		/four-digit/,
	);
});
