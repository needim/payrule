import { describe, expect, it } from "vite-plus/test";

import {
	createEngine,
	describeRule,
	enLocale,
	type Rule,
	type RuleParts,
	trLocale,
} from "../src";

const engine = createEngine({
	calendars: { default: { holidays: ["2026-01-01", "2026-05-01"] } },
});

describe("describeRule", () => {
	const cases: [Rule, string | undefined, string, string][] = [
		[{ freq: "monthly" }, undefined, "Monthly", "Her ay"],
		[
			{ freq: "daily", until: "+002026-12-31T23:30-03:00" },
			undefined,
			"Daily, until December 31, 2026",
			"Her gün, 31 Aralık 2026 tarihine kadar",
		],
		[
			{ freq: "daily", until: "2026-02-30" },
			undefined,
			"Daily, until 2026-02-30",
			"Her gün, 2026-02-30 tarihine kadar",
		],
		[
			{ freq: "monthly" },
			"2026-01-31",
			"Monthly on the 31st (or the month's last day)",
			"Her ayın 31. günü (yoksa ayın son günü)",
		],
		[
			{ freq: "monthly" },
			"+002026-01-31",
			"Monthly on the 31st (or the month's last day)",
			"Her ayın 31. günü (yoksa ayın son günü)",
		],
		[
			{ freq: "weekly" },
			"+002026-01-08T00:01+03:00",
			"Weekly on Thursday",
			"Her hafta perşembe günü",
		],
		[{ freq: "monthly" }, "2026-01-31oops", "Monthly", "Her ay"],
		[{ freq: "monthly" }, "2026-01-31Tgarbage", "Monthly", "Her ay"],
		[
			{ freq: "monthly" },
			"2026-01-15",
			"Monthly on the 15th",
			"Her ayın 15. günü",
		],
		[
			{ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
			undefined,
			"Monthly on the last business day",
			"Her ayın son iş günü",
		],
		[
			{ freq: "monthly", byDayType: "businessDay", bySetPos: [-2] },
			undefined,
			"Monthly on the second-to-last business day",
			"Her ayın sondan ikinci iş günü",
		],
		[
			{ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"], count: 10 },
			undefined,
			"Every 2 weeks on Monday and Thursday, 10 times",
			"2 haftada bir pazartesi ve perşembe günleri, 10 kez",
		],
		[
			{ freq: "weekly" },
			"2026-01-08",
			"Weekly on Thursday",
			"Her hafta perşembe günü",
		],
		[{ freq: "weekly" }, "2026-13-45", "Weekly", "Her hafta"],
		[{ freq: "yearly" }, "2026-13-45", "Yearly", "Her yıl"],
		[{ freq: "yearly" }, "soon", "Yearly", "Her yıl"],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [1], setPosScope: "month" },
			undefined,
			"Yearly on March 1st",
			"Her yıl 1 Mart",
		],
		[
			{ freq: "monthly", byWeekday: ["-1FR"] },
			undefined,
			"Monthly on the last Friday",
			"Her ayın son cuma günü",
		],
		[
			{ freq: "monthly", byWeekday: ["FR"] },
			undefined,
			"Every Friday",
			"Her cuma",
		],
		[
			{ freq: "monthly", byMonthDay: [1, 15] },
			undefined,
			"Monthly on the 1st and the 15th",
			"Her ayın 1. ve 15. günü",
		],
		[
			{ freq: "monthly", byMonthDay: [-1, -2, -4, 22, 23, 11] },
			undefined,
			"Monthly on the 11th, the 22nd, the 23rd, the last day, the second-to-last day and the 4th-to-last day",
			"Her ayın 11., 22., 23., son, sondan ikinci ve sondan dördüncü günü",
		],
		[
			{
				freq: "yearly",
				byMonth: [3, 9],
				byDayType: "weekday",
				bySetPos: [-1],
				setPosScope: "month",
			},
			undefined,
			"Yearly in March and September, on the last weekday of each month",
			"Her yıl mart ve eylül aylarında, ayın son hafta içi günü",
		],
		[
			{ freq: "yearly" },
			"2024-02-29",
			"Yearly on February 29th (or the month's last day)",
			"Her yıl 29 Şubat (yoksa ayın son günü)",
		],
		[
			{ freq: "yearly", byWeekday: ["1MO"], byMonth: [9] },
			undefined,
			"Yearly on the first Monday of September",
			"Her yıl eylül ayının ilk pazartesi günü",
		],
		[
			{ freq: "yearly", byDayType: "weekend", bySetPos: [1, -3] },
			"2026-05-05",
			"Yearly on the first and third-to-last weekend day of the year",
			"Her yılın ilk ve sondan üçüncü hafta sonu günü",
		],
		[
			{ freq: "daily", byDayType: "businessDay" },
			undefined,
			"Every business day",
			"Her iş günü",
		],
		[
			{ freq: "daily", byWeekday: ["SA", "SU"], byMonth: [7] },
			undefined,
			"Every Saturday and Sunday in July",
			"Temmuz ayında her cumartesi ve pazar",
		],
		[{ freq: "daily", count: 1 }, undefined, "Once", "Bir kez"],
		[
			{ freq: "monthly", byWeekday: ["-1FR"], count: 1 },
			undefined,
			"Monthly on the last Friday, once",
			"Her ayın son cuma günü, bir kez",
		],
		[
			{ freq: "yearly", byMonth: [3], count: 1 },
			undefined,
			"Yearly in March, once",
			"Her yıl mart ayında, bir kez",
		],
		[
			{ freq: "monthly", byWeekday: ["2TU", "4TU"] },
			undefined,
			"Monthly on the second and fourth Tuesday",
			"Her ayın ikinci ve dördüncü salı günü",
		],
		[
			{ freq: "yearly", byMonth: [9], byWeekday: ["1MO", "FR"] },
			undefined,
			"Yearly on the first Monday and every Friday of September",
			"Her yıl eylül ayının ilk pazartesi günü ve her cuma",
		],
		[
			{ freq: "yearly", byMonth: [9], byWeekday: ["MO", "TU"], bySetPos: [1] },
			undefined,
			"Yearly on the first of the Mondays and Tuesdays of September",
			"Her yıl eylül ayının pazartesi ve salı günlerinden ilki",
		],
		[
			{ freq: "daily", byWeekday: ["MO"] },
			undefined,
			"Every Monday",
			"Her pazartesi",
		],
		[
			{ freq: "yearly", byWeekday: ["FR"] },
			undefined,
			"Yearly on every Friday",
			"Her yıl her cuma",
		],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [13], byWeekday: ["FR"] },
			undefined,
			"Yearly on March 13th when it is a Friday",
			"Her yıl 13 Mart, cuma gününe denk gelirse",
		],
		[
			{ freq: "yearly", byMonth: [4], byMonthDay: [30, 31], byWeekday: ["FR"] },
			undefined,
			"Yearly on the 30th and the 31st of April (or the month's last day) when it is a Friday",
			"Her yıl nisan ayının 30. ve 31. günü (yoksa ayın son günü), cuma gününe denk gelirse",
		],
		[
			{ freq: "monthly", byMonthDay: [21, 22, 23, 2, 3, 12] },
			undefined,
			"Monthly on the 2nd, the 3rd, the 12th, the 21st, the 22nd and the 23rd",
			"Her ayın 2., 3., 12., 21., 22. ve 23. günü",
		],
		[
			{
				freq: "yearly",
				setPosScope: "month",
				byDayType: "businessDay",
				byMonthDay: [1, 2],
				bySetPos: [1],
			},
			undefined,
			"Yearly on the first business day among the 1st and the 2nd of each month",
			"Her yıl her ayın 1. ve 2. günleri arasından ilk iş günü",
		],
		[
			{ freq: "yearly", byMonthDay: [1, 15], bySetPos: [1] },
			undefined,
			"Yearly on the 1st and the 15th of every month, the first of these each year",
			"Her yıl her ayın 1. ve 15. günü, her yıl bunlardan ilki",
		],
		[
			{
				freq: "monthly",
				byMonth: [6],
				byDayType: "businessDay",
				bySetPos: [-1],
			},
			undefined,
			"Yearly on the last business day of June",
			"Her yıl haziran ayının son iş günü",
		],
		[
			{ freq: "monthly", byMonth: [3], byWeekday: ["FR"] },
			undefined,
			"Every Friday in March",
			"Mart ayında her cuma",
		],
		[
			{ freq: "monthly", interval: 3, byMonth: [3], byMonthDay: [1] },
			undefined,
			"Every 3 months on the 1st in March",
			"3 ayda bir mart ayının 1. günü",
		],
		[
			{ freq: "daily", byMonth: [7], byMonthDay: [15] },
			undefined,
			"Yearly on July 15th",
			"Her yıl 15 Temmuz",
		],
		[
			{ freq: "weekly", byMonth: [7], byWeekday: ["TH"] },
			undefined,
			"Weekly on Thursday in July",
			"Her hafta temmuz ayında, perşembe günü",
		],
		[
			{ freq: "yearly", byWeekday: ["MO", "TU"], bySetPos: [1, -1] },
			undefined,
			"Yearly on the first and last of the Mondays and Tuesdays of the year",
			"Her yılın pazartesi ve salı günlerinden ilki ve sonuncusu",
		],
		[
			{ freq: "yearly", byMonth: [3] },
			undefined,
			"Yearly in March",
			"Her yıl mart ayında",
		],
		[
			{
				freq: "yearly",
				byMonth: [3, 9],
				byDayType: "businessDay",
				byMonthDay: [31],
				bySetPos: [1],
			},
			undefined,
			"Yearly in March and September, on the 31st (or the month's last day) when it is a business day, the first of these each year",
			"Her yıl mart ve eylül aylarında, ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse, bunlardan ilki",
		],
		[
			{
				freq: "yearly",
				byDayType: "businessDay",
				byMonthDay: [31],
				bySetPos: [1],
			},
			undefined,
			"Yearly on the 31st of every month (or the month's last day) when it is a business day, the first of these each year",
			"Her yıl her ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse, her yıl bunlardan ilki",
		],
		[
			{ freq: "yearly", byMonth: [2], byMonthDay: [-1] },
			undefined,
			"Yearly on the last day of February",
			"Her yıl şubat ayının son günü",
		],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [1, 15] },
			undefined,
			"Yearly on the 1st and the 15th of March",
			"Her yıl mart ayının 1. ve 15. günü",
		],
		[
			{ freq: "monthly", byMonth: [1, 3], byMonthDay: [31] },
			undefined,
			"Yearly in January and March, on the 31st",
			"Her yıl ocak ve mart aylarında, ayın 31. günü",
		],
		[
			{ freq: "monthly", byMonth: [1, 3] },
			undefined,
			"Yearly in January and March",
			"Her yıl ocak ve mart aylarında",
		],
		[
			{ freq: "monthly", interval: 3, byWeekday: ["-1FR"] },
			undefined,
			"Every 3 months on the last Friday",
			"3 ayda bir ayın son cuma günü",
		],
		[
			{ freq: "weekly", byDayType: "businessDay", bySetPos: [1] },
			undefined,
			"Weekly on the first business day",
			"Her haftanın ilk iş günü",
		],
		[
			{ freq: "monthly", byWeekday: ["FR", "1MO", "-1FR"] },
			undefined,
			"Monthly on the first Monday, the last Friday and every Friday",
			"Her ayın ilk pazartesi günü, son cuma günü ve her cuma",
		],
		[
			{ freq: "monthly", byDayType: "businessDay" },
			undefined,
			"Every business day",
			"Her iş günü",
		],
		[
			{ freq: "yearly", byMonth: [3], byWeekday: ["FR"] },
			undefined,
			"Yearly in March, on every Friday",
			"Her yıl mart ayında her cuma",
		],
		[
			{ freq: "yearly", interval: 2, byMonth: [3], byWeekday: ["FR"] },
			undefined,
			"Every 2 years in March, on every Friday",
			"2 yılda bir mart ayında her cuma",
		],
		[
			{ freq: "monthly", interval: 2, byMonthDay: [1, 15], bySetPos: [-1] },
			undefined,
			"Every 2 months on the 1st and the 15th, the last of these each month",
			"2 ayda bir ayın 1. ve 15. günü, her ay bunlardan sonuncusu",
		],
		[
			{ freq: "monthly", byMonthDay: [15], bySetPos: [1] },
			undefined,
			"Monthly on the 15th",
			"Her ayın 15. günü",
		],
		[
			{ freq: "yearly", byMonth: [9], byWeekday: ["-1FR"] },
			undefined,
			"Yearly on the last Friday of September",
			"Her yıl eylül ayının son cuma günü",
		],
		[
			{ freq: "monthly", byMonth: [3], byMonthDay: [1] },
			undefined,
			"Yearly on March 1st",
			"Her yıl 1 Mart",
		],
		[
			{ freq: "monthly", byMonthDay: [31], byWeekday: ["FR"], skip: "omit" },
			undefined,
			"Monthly on the 31st (only in months that have it) when it is a Friday",
			"Her ayın 31. günü (yalnızca o günün olduğu aylarda), cuma gününe denk gelirse",
		],
		[
			{ freq: "daily", byDayType: "weekend", byWeekday: ["SA"] },
			undefined,
			"Every weekend day that is a Saturday",
			"Cumartesi olan her hafta sonu günü",
		],
		[
			{ freq: "monthly", byMonthDay: [-2, 6], bySetPos: [-2, 6] },
			undefined,
			"Monthly on the 6th and the second-to-last day, the 6th and second-to-last of these each month",
			"Her ayın 6. ve sondan ikinci günü, bunlardan 6. sıradaki ve sondan ikincisi",
		],
		[
			{ freq: "monthly", byWeekday: ["1MO", "FR"] },
			undefined,
			"Monthly on the first Monday and every Friday",
			"Her ayın ilk pazartesi günü ve her cuma",
		],
		[
			{ freq: "monthly", byWeekday: ["MO", "FR"] },
			undefined,
			"Every Monday and Friday",
			"Her pazartesi ve cuma",
		],
		[
			{ freq: "daily", interval: 2, byWeekday: ["SA"] },
			undefined,
			"Every 2 days on Saturday",
			"2 günde bir cumartesi günü",
		],
		[
			{ freq: "monthly", byWeekday: ["1MO", "-1FR"], bySetPos: [6, -2] },
			undefined,
			"Monthly on the first Monday and the last Friday, the 6th and second-to-last of these each month",
			"Her ayın ilk pazartesi günü ve son cuma günü, bunlardan 6. sıradaki ve sondan ikincisi",
		],
		[
			{
				freq: "monthly",
				byDayType: "businessDay",
				byMonthDay: [31],
				bySetPos: [1],
			},
			undefined,
			"Monthly on the 31st (or the month's last day) when it is a business day",
			"Her ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse",
		],
		[
			{ freq: "yearly", byMonthDay: [13], byWeekday: ["FR"] },
			undefined,
			"Yearly on the 13th of every month when it is a Friday",
			"Her yıl her ayın 13. günü, cuma gününe denk gelirse",
		],
		[
			{ freq: "daily", byMonthDay: [15] },
			undefined,
			"Monthly on the 15th",
			"Her ayın 15. günü",
		],
		[
			{ freq: "monthly", byDayType: "weekend", byWeekday: ["SA"] },
			undefined,
			"Every weekend day that is a Saturday",
			"Cumartesi olan her hafta sonu günü",
		],
		[
			{ freq: "monthly", byMonthDay: [13], byWeekday: ["FR", "SA"] },
			undefined,
			"Monthly on the 13th when it is a Friday or Saturday",
			"Her ayın 13. günü, cuma veya cumartesi gününe denk gelirse",
		],
		[
			{
				freq: "monthly",
				byMonthDay: [31],
				skip: "forward",
				until: "2026-12-31",
			},
			undefined,
			"Monthly on the 31st (or the 1st of the next month), until December 31, 2026",
			"Her ayın 31. günü (yoksa sonraki ayın 1. günü), 31 Aralık 2026 tarihine kadar",
		],
		[
			{ freq: "monthly", byMonthDay: [30], skip: "omit" },
			undefined,
			"Monthly on the 30th (only in months that have it)",
			"Her ayın 30. günü (yalnızca o günün olduğu aylarda)",
		],
		[
			{ freq: "monthly", interval: 3 },
			undefined,
			"Every 3 months",
			"3 ayda bir",
		],
		[
			{ freq: "monthly", byWeekday: ["MO", "TU"], bySetPos: [6] },
			undefined,
			"Monthly on the 6th of the Mondays and Tuesdays",
			"Her ayın pazartesi ve salı günlerinden 6. sıradaki",
		],
		[
			{
				freq: "monthly",
				byDayType: "businessDay",
				byWeekday: ["FR"],
				byMonthDay: [1, 2],
				bySetPos: [1],
			},
			undefined,
			"Monthly on the first business day that is a Friday among the 1st and the 2nd",
			"Her ayın 1. ve 2. günleri arasından ilk cuma olan iş günü",
		],
		// A yearly rule that picks its own days runs through the whole year.
		[
			{ freq: "yearly", byMonthDay: [10] },
			"2026-03-05",
			"Yearly on the 10th of every month",
			"Her yıl her ayın 10. günü",
		],
		[
			{ freq: "yearly", byMonthDay: [31] },
			"2026-03-05",
			"Yearly on the 31st of every month (or the month's last day)",
			"Her yıl her ayın 31. günü (yoksa ayın son günü)",
		],
		[
			{ freq: "yearly", byWeekday: ["1MO"] },
			"2026-03-05",
			"Yearly on the first Monday of the year",
			"Her yılın ilk pazartesi günü",
		],
		[
			{ freq: "yearly", byMonthDay: [1], byWeekday: ["1MO"] },
			"2026-01-01",
			"Yearly on the 1st of every month when it is the first Monday of the year",
			"Her yıl her ayın 1. günü, yılın ilk pazartesi gününe denk gelirse",
		],
		[
			{
				freq: "yearly",
				byMonthDay: [-1],
				byWeekday: ["FR", "-1TH"],
				byDayType: "businessDay",
				bySetPos: [1],
				setPosScope: "month",
			},
			undefined,
			"Yearly on the last day of every month when it is a Friday or the last Thursday of the year and a business day",
			"Her yıl her ayın son günü, cuma veya yılın son perşembe gününe denk gelirse ve iş günüyse",
		],
		[
			{ freq: "yearly", byMonth: [6], byMonthDay: [1], byWeekday: ["1MO"] },
			undefined,
			"Yearly on June 1st when it is the first Monday",
			"Her yıl 1 Haziran, ayın ilk pazartesi gününe denk gelirse",
		],
		[
			{ freq: "yearly", byMonth: [1, 1], bySetPos: [2] },
			"2026-01-01",
			"No occurrences",
			"Ödeme oluşmaz",
		],
		[
			{
				freq: "yearly",
				byMonth: [6, 6],
				byMonthDay: [1, 1, 15],
				byWeekday: ["1MO", "01MO", "FR", "FR"],
				bySetPos: [1, 1],
			},
			undefined,
			"Yearly on the 1st and the 15th of June when it is the first Monday or a Friday, the first of these each year",
			"Her yıl haziran ayının 1. ve 15. günü, ayın ilk pazartesi veya cuma gününe denk gelirse, bunlardan ilki",
		],
		[
			{ freq: "yearly", byWeekday: ["FR"], bySetPos: [-1] },
			undefined,
			"Yearly on the last Friday of the year",
			"Her yılın son cuma günü",
		],
		[
			{
				freq: "yearly",
				byWeekday: ["FR"],
				bySetPos: [-1],
				setPosScope: "month",
			},
			undefined,
			"Yearly on the last Friday of each month",
			"Her yıl her ayın son cuma günü",
		],
		[
			{
				freq: "yearly",
				byMonth: [9],
				byDayType: "businessDay",
				bySetPos: [-1],
			},
			undefined,
			"Yearly on the last business day of September",
			"Her yıl eylül ayının son iş günü",
		],
		// Positions that no single phrase says: which of the days listed.
		[
			{ freq: "yearly", byMonth: [3, 9], bySetPos: [1] },
			undefined,
			"Yearly in March and September, the first of these each year",
			"Her yıl mart ve eylül aylarında, bunlardan ilki",
		],
		[
			{ freq: "yearly", byMonth: [3, 9], bySetPos: [2] },
			undefined,
			"Yearly in March and September, the second of these each year",
			"Her yıl mart ve eylül aylarında, bunlardan ikincisi",
		],
		[
			{ freq: "yearly", byMonth: [3, 9], byWeekday: ["FR"], bySetPos: [-1] },
			undefined,
			"Yearly in March and September, on every Friday, the last of these each year",
			"Her yıl mart ve eylül aylarında her cuma, bunlardan sonuncusu",
		],
		[
			{
				freq: "yearly",
				byMonth: [3, 9],
				byDayType: "businessDay",
				bySetPos: [1],
			},
			undefined,
			"Yearly in March and September, on every business day, the first of these each year",
			"Her yıl mart ve eylül aylarında her iş günü, bunlardan ilki",
		],
		[
			{ freq: "yearly", byMonth: [3, 9], bySetPos: [-1] },
			"2026-03-05",
			"Yearly in March and September, on the 5th, the last of these each year",
			"Her yıl mart ve eylül aylarında, ayın 5. günü, bunlardan sonuncusu",
		],
		[
			{ freq: "monthly", byMonthDay: [1, 15], bySetPos: [-1] },
			undefined,
			"Monthly on the 1st and the 15th, the last of these each month",
			"Her ayın 1. ve 15. günü, bunlardan sonuncusu",
		],
		[
			{ freq: "monthly", byWeekday: ["1MO", "-1FR"], bySetPos: [1] },
			undefined,
			"Monthly on the first Monday and the last Friday, the first of these each month",
			"Her ayın ilk pazartesi günü ve son cuma günü, bunlardan ilki",
		],
		[
			{ freq: "weekly", byWeekday: ["MO", "FR"], bySetPos: [-1] },
			undefined,
			"Weekly on Monday and Friday, the last of these each week",
			"Her hafta pazartesi ve cuma günleri, bunlardan sonuncusu",
		],
		[
			{
				freq: "yearly",
				byMonthDay: [1, 15],
				bySetPos: [1],
				setPosScope: "month",
			},
			undefined,
			"Yearly on the 1st and the 15th of every month, the first of these each month",
			"Her yıl her ayın 1. ve 15. günü, her ay bunlardan ilki",
		],
		[{ freq: "monthly", bySetPos: [1] }, undefined, "Monthly", "Her ay"],
		[
			{ freq: "monthly", byDayType: "businessDay", byMonthDay: [31] },
			undefined,
			"Monthly on the 31st (or the month's last day) when it is a business day",
			"Her ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse",
		],
	];
	it("recognizes months outside the interval and positions outside the candidate list", () => {
		const start = "2026-01-31";
		const annual: Rule = { freq: "monthly", interval: 12, byMonthDay: [31] };
		for (const rule of [
			{ ...annual, byMonth: [2] },
			{ freq: "monthly", byMonthDay: [1, 1], bySetPos: [2] },
			{ freq: "monthly", byMonthDay: [31, -1], bySetPos: [2] },
			{
				freq: "monthly",
				byMonthDay: [-31, 1],
				bySetPos: [-2],
				skip: "forward",
			},
			{ freq: "monthly", byMonth: [2], byMonthDay: [30], skip: "omit" },
			{ freq: "yearly", byMonth: [2], skip: "omit" },
			{ freq: "yearly", byMonth: [1, 2], bySetPos: [2], skip: "omit" },
			{ freq: "weekly", byWeekday: ["MO"], bySetPos: [-2] },
			{ freq: "monthly", byWeekday: ["1MO"], bySetPos: [2] },
			{ freq: "monthly", byWeekday: ["6MO"] },
			{ freq: "monthly", byWeekday: ["MO"], bySetPos: [6] },
			{ freq: "monthly", byWeekday: ["MO", "1MO"], bySetPos: [-6] },
			{ freq: "monthly", byWeekday: ["MO", "1FR"], bySetPos: [7] },
			{ freq: "yearly", byMonth: [3, 9], byWeekday: ["-6MO"] },
			{ freq: "yearly", byWeekday: ["MO"], bySetPos: [54] },
			{
				freq: "yearly",
				byWeekday: ["MO"],
				bySetPos: [6],
				setPosScope: "month",
			},
			{ freq: "yearly", byMonth: [3, 9], byMonthDay: [15], bySetPos: [3] },
			{ freq: "yearly", byMonthDay: [1], bySetPos: [2], setPosScope: "month" },
		] satisfies Rule[]) {
			const series = engine.compile({ start, rule, until: "2030-12-31" });
			expect([...series.originals()]).toEqual([]);
			expect(describeRule(rule, { start })).toBe("No occurrences");
			expect(describeRule(rule, { start, locale: trLocale })).toBe(
				"Ödeme oluşmaz",
			);
		}
		const reachable = { ...annual, byMonth: [1, 2] };
		expect(describeRule(reachable, { start })).toBe(
			"Every 12 months on the 31st in January",
		);
		expect(describeRule(reachable, { start, locale: trLocale })).toBe(
			"12 ayda bir ocak ayının 31. günü",
		);
	});

	it("counts distinct dates across the whole year before describing positions", () => {
		const start = "2000-01-01";
		const until = "2399-12-31";
		const open = createEngine({ calendars: { default: { weekendDays: [] } } });
		for (const rule of [
			// January has two dates but February has only one.
			{
				freq: "yearly",
				byMonth: [1, 2],
				byMonthDay: [1, 31],
				skip: "omit",
				bySetPos: [4],
			},
			{ freq: "yearly", byMonth: [1, 2], byMonthDay: [30, -1], bySetPos: [-4] },
			// February's 31st and March's 1st are the same candidate.
			{
				freq: "yearly",
				byMonth: [3, 2],
				byMonthDay: [1, 31],
				skip: "forward",
				bySetPos: [4],
			},
			// Twelve firsts plus seven 31sts, even in leap years.
			{ freq: "yearly", byMonthDay: [1, 31], skip: "forward", bySetPos: [-20] },
			// Even with every day open, January plus February has at most 60 days.
			{
				freq: "yearly",
				byMonth: [1, 2],
				byDayType: "businessDay",
				bySetPos: [61],
			},
		] satisfies Rule[]) {
			expect([...open.compile({ start, until, rule }).originals()]).toEqual([]);
			expect(describeRule(rule, { start })).toBe("No occurrences");
			expect(describeRule(rule, { start, locale: trLocale })).toBe(
				"Ödeme oluşmaz",
			);
		}
	});

	it("counts only weekday positions that can coexist in the same period", () => {
		const start = "2000-01-01";
		const until = "2399-12-31";
		for (const rule of [
			// Only three consecutive weekdays can occur five times in a month.
			{ freq: "monthly", byWeekday: ["MO", "TH"], bySetPos: [10] },
			// A fifth-to-last Monday can only be the first Monday.
			{ freq: "monthly", byWeekday: ["1MO", "-5MO"], bySetPos: [-2] },
			{ freq: "monthly", byMonthDay: [1, 2], byWeekday: ["MO"], bySetPos: [2] },
			{ freq: "monthly", byMonthDay: [30], byWeekday: ["1MO"] },
			// January and February together can hold at most nine Mondays.
			{ freq: "yearly", byMonth: [1, 2], byWeekday: ["MO"], bySetPos: [10] },
			{ freq: "yearly", byWeekday: ["MO", "TH"], bySetPos: [106] },
			{
				freq: "yearly",
				byWeekday: ["MO", "TH"],
				bySetPos: [10],
				setPosScope: "month",
			},
		] satisfies Rule[]) {
			expect([...engine.compile({ start, until, rule }).originals()]).toEqual(
				[],
			);
			expect(describeRule(rule, { start })).toBe("No occurrences");
			expect(describeRule(rule, { locale: trLocale })).toBe("Ödeme oluşmaz");
		}
	});

	it("accounts for the weekday and leap years reachable from a known start", () => {
		const start = "2025-02-28"; // Friday
		for (const rule of [
			{ freq: "daily", interval: 7, byWeekday: ["MO", "TU"] },
			{ freq: "monthly", interval: 48, byMonthDay: [29], skip: "omit" },
			// A fifth Monday is possible without an anchor, but never in
			// this sequence of 28-day Februaries.
			{ freq: "monthly", interval: 48, byWeekday: ["MO"], bySetPos: [5] },
			{
				freq: "yearly",
				interval: 4,
				byMonth: [2],
				byMonthDay: [29],
				skip: "omit",
			},
		] satisfies Rule[]) {
			expect([
				...engine.compile({ start, until: "2425-02-27", rule }).originals(),
			]).toEqual([]);
			expect(describeRule(rule, { start })).toBe("No occurrences");
			expect(describeRule(rule, { start, locale: trLocale })).toBe(
				"Ödeme oluşmaz",
			);
			expect(describeRule(rule)).not.toBe("No occurrences");
		}
		expect(
			describeRule(
				{ freq: "daily", interval: 7, byWeekday: ["MO", "FR"] },
				{ start },
			),
		).toBe("Every 7 days on Friday");
		expect(
			describeRule(
				{
					freq: "yearly",
					interval: 3,
					byMonth: [2],
					byMonthDay: [29],
					skip: "omit",
				},
				{ start },
			),
		).not.toBe("No occurrences");
	});

	it("checks the full calendar phase before promising a filtered day or week", () => {
		const cases: [Rule, string, string, string, (d: Date) => boolean][] = [
			[
				{
					freq: "daily",
					interval: 27,
					byMonth: [2],
					byMonthDay: [29],
					skip: "omit",
					byWeekday: ["SU"],
				},
				"2000-01-01",
				"2000-01-03",
				"2032-02-29",
				(d) =>
					d.getUTCMonth() === 1 && d.getUTCDate() === 29 && d.getUTCDay() === 0,
			],
			[
				{ freq: "weekly", interval: 2319, byMonth: [4] },
				"2000-01-03",
				"2000-01-10",
				"2222-04-01",
				(d) => d.getUTCMonth() === 3,
			],
		];
		for (const [rule, start, reachable, first, matches] of cases) {
			// Walk the actual interval modulo 400 Gregorian years independently.
			const step = (rule.interval ?? 1) * (rule.freq === "weekly" ? 7 : 1);
			for (let n = 0; ; n += step) {
				const day = new Date(Date.parse(start) + (n % 146097) * 86400000);
				if (matches(day)) throw new Error(day.toISOString());
				if ((n + step) % 146097 === 0) break;
			}
			expect(describeRule(rule, { start })).toBe("No occurrences");
			expect(describeRule(rule, { start, locale: trLocale })).toBe(
				"Ödeme oluşmaz",
			);
			expect(describeRule(rule)).not.toBe("No occurrences");
			expect(describeRule(rule, { start: reachable })).not.toBe(
				"No occurrences",
			);
			expect(
				engine.compile({ start: reachable, rule }).originals().next().value,
			).toBe(first);
		}
		const monday: Rule = {
			freq: "daily",
			interval: 2,
			byWeekday: ["MO"],
			byDayType: "weekend",
			byMonth: [1],
		};
		expect(describeRule(monday, { start: "2000-01-03" })).not.toBe(
			"No occurrences",
		);
	});

	it("only names the months an anchored day or week can reach", () => {
		const weekly: Rule = { freq: "weekly", interval: 2319, byMonth: [1, 4] };
		const daily: Rule = {
			freq: "daily",
			interval: 27,
			byMonth: [1, 2],
			byMonthDay: [29],
			byWeekday: ["SU"],
			skip: "omit",
		};
		for (const [rule, start, step] of [
			[weekly, "2000-01-03", 2319 * 7],
			[daily, "2000-01-01", 27],
		] as const) {
			const months = new Set<number>();
			for (let n = 0; ; n += step) {
				const date = new Date(Date.parse(start) + (n % 146097) * 86400000);
				const month = date.getUTCMonth() + 1;
				if (
					rule.byMonth?.includes(month) &&
					(rule === weekly ||
						(date.getUTCDay() === 0 && date.getUTCDate() === 29))
				)
					months.add(month);
				if ((n + step) % 146097 === 0) break;
			}
			expect([...months]).toEqual([1]);
			const locale = (parts: RuleParts) => parts.months.join(",");
			expect(describeRule(rule, { start, locale })).toBe("1");
			expect(describeRule(rule, { locale })).toBe(rule.byMonth?.join(","));
		}
		expect(describeRule(weekly, { start: "2000-01-03" })).toBe(
			"Every 2319 weeks on Monday in January",
		);
		expect(describeRule(daily, { start: "2000-01-01", locale: trLocale })).toBe(
			"27 günde bir ocak ayının 29. günü, pazar gününe denk gelirse",
		);
		expect(
			describeRule(
				{
					freq: "daily",
					interval: 2,
					byMonth: [1, 2, 3, 4],
					byMonthDay: [31],
					skip: "omit",
				},
				{ start: "2026-01-01" },
			),
		).toBe("Every 2 days on the 31st in January and March");
	});

	it("keeps the source of a forward spill and both months of a split week's position", () => {
		const cases: [Rule, string, string, string][] = [
			[
				{
					freq: "daily",
					interval: 2319,
					byMonth: [2, 4],
					byMonthDay: [31],
					skip: "forward",
				},
				"2000-03-01",
				"2400-03-01",
				"2",
			],
			[
				{
					freq: "weekly",
					interval: 2319,
					byWeekday: ["MO", "SU"],
					byMonth: [1, 2, 5],
					bySetPos: [2],
				},
				"2000-01-31",
				"2000-02-06",
				"1,2",
			],
		];
		for (const [rule, start, first, months] of cases) {
			expect(engine.compile({ start, rule }).originals().next().value).toBe(
				first,
			);
			expect(
				describeRule(rule, {
					start,
					locale: (p) => (p.empty ? "none" : p.months.join(",")),
				}),
			).toBe(months);
		}
	});

	it("leaves one weekday open when counting the most possible weekend days", () => {
		const custom = createEngine({
			calendars: { default: { weekendDays: [1, 2, 3, 4, 5, 6] } },
		});
		const cases: [Rule, number, string][] = [
			[{ freq: "weekly" }, 6, "2000-01-01"],
			[{ freq: "monthly" }, 27, "2000-03-31"],
			[{ freq: "yearly", setPosScope: "month" }, 27, "2000-03-31"],
			[{ freq: "yearly", byMonth: [1, 2] }, 52, "2008-02-29"],
			[{ freq: "yearly" }, 314, "2004-12-31"],
		];
		for (const [base, max, first] of cases) {
			const rule: Rule = { ...base, byDayType: "weekend", bySetPos: [max] };
			const plan = custom.compile({ start: "2000-01-01", rule });
			expect(plan.originals().next().value).toBe(first);
			expect(describeRule(rule)).not.toBe("No occurrences");
			for (const n of [max + 1, -max - 1]) {
				const impossible = { ...rule, bySetPos: [n] };
				expect(describeRule(impossible)).toBe("No occurrences");
				expect(describeRule(impossible, { locale: trLocale })).toBe(
					"Ödeme oluşmaz",
				);
			}
		}
	});

	it("keeps reachable positions at the month and year limits", () => {
		const start = "2024-01-01";
		const cases: [Rule, string][] = [
			[
				{ freq: "monthly", byWeekday: ["MO", "TU"], bySetPos: [10] },
				"2024-01-30",
			],
			[
				{ freq: "yearly", byMonth: [1, 2], byWeekday: ["MO"], bySetPos: [9] },
				"2024-02-26",
			],
			[
				{ freq: "yearly", byWeekday: ["MO", "TU"], bySetPos: [106] },
				"2024-12-31",
			],
			[
				{
					freq: "monthly",
					byMonthDay: [31, -1],
					bySetPos: [2],
					skip: "forward",
				},
				"2024-03-01",
			],
			[
				{ freq: "yearly", byMonth: [2], byMonthDay: [29], skip: "omit" },
				"2024-02-29",
			],
			[
				{
					freq: "yearly",
					byMonth: [1, 2],
					byMonthDay: [1, 29],
					skip: "omit",
					bySetPos: [4],
				},
				"2024-02-29",
			],
			[
				{
					freq: "yearly",
					byMonth: [2, 4],
					byMonthDay: [1, 31],
					skip: "forward",
					bySetPos: [4],
				},
				"2024-05-01",
			],
			[
				{
					freq: "yearly",
					byMonthDay: [1, 31],
					skip: "forward",
					bySetPos: [19],
				},
				"2024-12-31",
			],
			[
				{ freq: "monthly", byWeekday: ["MO", "1FR"], bySetPos: [6] },
				"2024-01-29",
			],
			[
				{
					freq: "yearly",
					byWeekday: ["6MO"],
					setPosScope: "month",
					bySetPos: [1],
				},
				"2024-02-05",
			],
			[{ freq: "yearly", byWeekday: ["MO"], bySetPos: [53] }, "2024-12-30"],
			[{ freq: "yearly", byWeekday: ["-53MO"] }, "2024-01-01"],
		];
		for (const [rule, expected] of cases) {
			const series = engine.compile({ start, rule, until: expected });
			expect([...series.originals()]).toEqual([expected]);
			expect(describeRule(rule, { start })).not.toBe("No occurrences");
			expect(describeRule(rule, { start, locale: trLocale })).not.toBe(
				"Ödeme oluşmaz",
			);
		}
	});

	it("says a week that doesn't start on Monday", () => {
		const rule: Rule = {
			freq: "weekly",
			interval: 2,
			byWeekday: ["TU", "SU"],
			weekStart: "SU",
		};
		expect(describeRule(rule)).toBe(
			"Every 2 weeks on Tuesday and Sunday, weeks starting on Sunday",
		);
		expect(describeRule(rule, { locale: trLocale })).toBe(
			"2 haftada bir salı ve pazar günleri, haftalar pazar günü başlar",
		);
		// Monday is the default, said or not; other rules have no weeks to start.
		expect(describeRule({ freq: "weekly", weekStart: "MO" })).toBe("Weekly");
		expect(describeRule({ freq: "monthly", weekStart: "SU" })).toBe("Monthly");
	});

	it.each([
		{
			start: "2024-02-29",
			rule: { freq: "yearly", interval: 20, skip: "forward" },
			day: "29",
			en: "Every 20 years on February 29th",
			tr: "20 yılda bir 29 Şubat",
		},
		{
			start: "2017-06-01",
			rule: {
				freq: "monthly",
				interval: 80,
				byMonth: [2],
				byMonthDay: [-29],
				skip: "omit",
			},
			day: "01",
			en: "Every 80 months on the 29th-to-last day in February",
			tr: "80 ayda bir şubat ayının sondan 29. günü",
		},
	] satisfies {
		start: string;
		rule: Rule;
		day: string;
		en: string;
		tr: string;
	}[])(
		"omits the missing-day note when a $rule.freq interval reaches only leap Februaries",
		({ start, rule, day, en, tr }) => {
			// Every 80 months from June visits February once every 20 years.
			// The full Gregorian cycle avoids all non-leap centuries.
			const expected = Array.from(
				{ length: 20 },
				(_, i) => `${2024 + i * 20}-02-${day}`,
			);
			const plan = engine.compile({ start, rule, until: "2423-12-31" });
			expect([...plan.originals()]).toEqual(expected);
			expect(describeRule(rule, { start })).toBe(en);
			expect(describeRule(rule, { start, locale: trLocale })).toBe(tr);
		},
	);

	it("keeps the missing-day note when the interval reaches 2100", () => {
		const start = "2024-02-29";
		const rule: Rule = { freq: "yearly", interval: 4, skip: "forward" };
		expect(engine.compile({ start, rule }).nextOriginal("2096-02-29")).toBe(
			"2100-03-01",
		);
		expect(describeRule(rule, { start })).toBe(
			"Every 4 years on February 29th (or the 1st of the next month)",
		);
	});

	it("names what makes a missing day possible, and only then", () => {
		const said = (rule: Rule, start?: string) =>
			describeRule(rule, { start: start ?? null });
		expect(said({ freq: "yearly", interval: 2 }, "2026-06-30")).toBe(
			"Every 2 years on June 30th",
		);
		expect(said({ freq: "yearly", byMonth: [4], byMonthDay: [31] })).toBe(
			"Yearly on April 31st (or the month's last day)",
		);
		expect(said({ freq: "monthly", byMonth: [1, 3], byMonthDay: [31] })).toBe(
			"Yearly in January and March, on the 31st",
		);
		expect(said({ freq: "monthly", byMonthDay: [-31] })).toBe(
			"Monthly on the 31st-to-last day (or the month's first day)",
		);
		// The notes follow the days: from the start first, then from the end.
		expect(
			said({ freq: "monthly", byMonthDay: [-31, 31], skip: "forward" }),
		).toBe(
			"Monthly on the 31st and the 31st-to-last day (or the 1st of the next month, or the month's first day)",
		);
		expect(said({ freq: "monthly", byMonthDay: [-31, 31], skip: "omit" })).toBe(
			"Monthly on the 31st and the 31st-to-last day (only in months that have it)",
		);
		// Only monthly and yearly rules take a day from the start.
		expect(said({ freq: "daily" }, "2026-01-31")).toBe("Daily");
		// Every 12 months from January is always January.
		expect(said({ freq: "monthly", interval: 12 }, "2026-01-31")).toBe(
			"Every 12 months on the 31st",
		);
		expect(said({ freq: "monthly", interval: 6 }, "2026-08-31")).toBe(
			"Every 6 months on the 31st (or the month's last day)",
		);
		// An end that isn't an ISO date is said as written.
		expect(said({ freq: "daily", until: "soon" })).toBe("Daily, until soon");
	});

	it("refuses a rule that isn't one", () => {
		expect(() => describeRule({ freq: "hourly" } as never)).toThrow(
			"Invalid rule: freq must be daily, weekly, monthly or yearly",
		);
		expect(() => describeRule(null as never)).toThrow(
			"Invalid rule: rule must be an object",
		);
	});

	it.each(cases)("%j from %s", (rule, start, english, turkish) => {
		expect(
			describeRule(rule, start === undefined ? undefined : { start }),
		).toBe(english);
		expect(describeRule(rule, { start: start ?? null, locale: enLocale })).toBe(
			english,
		);
		expect(describeRule(rule, { start: start ?? null, locale: trLocale })).toBe(
			turkish,
		);
	});

	it("keeps the weekday's scope independent of where bySetPos counts", () => {
		// January 1, 2024 and June 1, 2026 are Mondays. Only January 1
		// can be both the first of the month and the year's first Monday.
		const annual: Rule = {
			freq: "yearly",
			byMonthDay: [1],
			byWeekday: ["1MO"],
			bySetPos: [1],
			setPosScope: "month",
		};
		const dates = (rule: Rule) =>
			engine
				.compile({ start: "2024-01-01", rule })
				.between("2024-01-01", "2026-12-31")
				.map((o) => o.originalDate);
		expect(dates(annual)).toEqual(["2024-01-01"]);
		const named = { ...annual, byMonth: [1, 6] };
		expect(dates(named)).toEqual(["2024-01-01", "2026-06-01"]);
		expect(describeRule(annual)).toContain("first Monday of the year");
		expect(describeRule(annual, { locale: trLocale })).toContain(
			"yılın ilk pazartesi",
		);
		expect(describeRule(named)).not.toContain("of the year");
		expect(describeRule(named, { locale: trLocale })).toContain(
			"ayın ilk pazartesi",
		);
	});

	it("in Turkish, every other period", () => {
		const every = (freq: Rule["freq"]) =>
			describeRule({ freq, interval: 2 }, { locale: trLocale });
		expect(every("daily")).toBe("2 günde bir");
		expect(every("weekly")).toBe("2 haftada bir");
		expect(every("monthly")).toBe("2 ayda bir");
		expect(every("yearly")).toBe("2 yılda bir");
		// An end that isn't an ISO date is said as written.
		expect(
			describeRule({ freq: "daily", until: "soon" }, { locale: trLocale }),
		).toBe("Her gün, soon tarihine kadar");
		expect(
			describeRule(
				{ freq: "daily", until: "2026-13-01" },
				{ locale: trLocale },
			),
		).toBe("Her gün, 2026-13-01 tarihine kadar");
	});

	it("gives a locale of your own the rule's parts", () => {
		const parts: RuleParts[] = [];
		const locale = (given: RuleParts) => {
			parts.push(given);
			return `${given.interval}× ${given.freq}`;
		};
		expect(
			describeRule(
				{
					freq: "monthly",
					byMonthDay: [1, 31],
					bySetPos: [1],
					until: "2026-12-31",
				},
				{ locale },
			),
		).toBe("1× monthly");
		expect(
			describeRule(
				{ freq: "weekly", count: 3 },
				{ start: "2026-01-08", locale },
			),
		).toBe("1× weekly");
		expect(parts).toEqual([
			{
				freq: "monthly",
				interval: 1,
				months: [],
				days: {
					type: "monthDays",
					monthDays: [1, 31],
					dayType: null,
					weekdays: [],
					positions: [],
					everyMonth: false,
				},
				missing: ["lastDay"],
				pick: { positions: [1], per: "month" },
				weekStart: null,
				count: null,
				until: "2026-12-31",
			},
			{
				freq: "weekly",
				interval: 1,
				months: [],
				days: {
					type: "weekdays",
					weekdays: [{ day: "TH", nth: 0 }],
					ofYear: false,
					dayType: null,
				},
				missing: [],
				pick: null,
				weekStart: null,
				count: 3,
				until: null,
			},
		]);
	});
});

describe("describeRule", () => {
	it("keeps a weekday's position among days of the month", () => {
		const rule = {
			freq: "monthly" as const,
			byMonthDay: [1, 8, 15, 22, 29],
			byWeekday: ["1MO" as const],
		};
		expect(describeRule(rule)).toBe(
			"Monthly on the 1st, the 8th, the 15th, the 22nd and the 29th (or the month's last day) when it is the first Monday",
		);
		expect(describeRule(rule, { locale: trLocale })).toBe(
			"Her ayın 1., 8., 15., 22. ve 29. günü (yoksa ayın son günü), ayın ilk pazartesi gününe denk gelirse",
		);
		const mixed = {
			...rule,
			byWeekday: ["1MO" as const, "FR" as const],
			byDayType: "businessDay" as const,
		};
		expect(describeRule(mixed)).toBe(
			"Monthly on the 1st, the 8th, the 15th, the 22nd and the 29th (or the month's last day) when it is the first Monday or a Friday and a business day",
		);
		expect(describeRule(mixed, { locale: trLocale })).toBe(
			"Her ayın 1., 8., 15., 22. ve 29. günü (yoksa ayın son günü), ayın ilk pazartesi veya cuma gününe denk gelirse ve iş günüyse",
		);
	});
});
