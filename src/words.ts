/**
 * A rule from words: what a person types into a "repeats" field, in English or Turkish. The
 * reverse of `describeRule` for the rules people say, and strict about the rest: a word it
 * doesn't know makes the whole text unreadable, rather than a rule that leaves it out.
 */

import type { Frequency, Rule, WeekdayCode } from "./rule";
import { validateRule } from "./rule";
import { isValidCivil } from "./calendar";

type Token =
	| { t: "freq"; freq: Frequency; interval?: number }
	| { t: "unit"; freq: Frequency; per?: boolean }
	| { t: "every" }
	| { t: "other" }
	| { t: "per" }
	| { t: "num"; n: number }
	| { t: "ord"; n: number }
	| { t: "pos"; n: number }
	| { t: "fromEnd" }
	| { t: "weekday"; code: WeekdayCode }
	| { t: "month"; m: number }
	| { t: "dayType"; type: NonNullable<Rule["byDayType"]> }
	| { t: "day" }
	| { t: "that" }
	| { t: "times" }
	| { t: "weekStart" }
	| { t: "once" }
	| { t: "until" }
	| { t: "date"; iso: string }
	| { t: "skip"; skip: NonNullable<Rule["skip"]> | null }
	| { t: "filler" };

interface Language {
	lower(text: string): string;
	/** Several words read as one token, longest first. */
	phrases: readonly [string, Token][];
	/** One word. */
	word(word: string): Token | null;
	/** A date written out, in the language's order. */
	dateOrder: "monthDay" | "dayMonth";
}

const WEEKDAY_CODES: readonly WeekdayCode[] = [
	"MO",
	"TU",
	"WE",
	"TH",
	"FR",
	"SA",
	"SU",
];
const filler: Token = { t: "filler" };

/** An English name, its plural ("Mondays") or its first three letters or more ("Mon", "Sept"). */
const enName = (word: string, names: readonly string[]) =>
	names.findIndex(
		(name) =>
			word === `${name}s` || (word.length >= 3 && name.startsWith(word)),
	) + 1;

const EN_WEEKDAYS = [
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
	"sunday",
];
const EN_MONTHS = [
	"january",
	"february",
	"march",
	"april",
	"may",
	"june",
	"july",
	"august",
	"september",
	"october",
	"november",
	"december",
];
const EN_POSITIONS = ["first", "second", "third", "fourth", "fifth"];

const en: Language = {
	lower: (text) => text.toLowerCase(),
	dateOrder: "monthDay",
	phrases: [
		["or the 1st of the next month", { t: "skip", skip: "forward" }],
		["or the month's last day", { t: "skip", skip: "backward" }],
		["or the month's first day", { t: "skip", skip: null }],
		["only in months that have it", { t: "skip", skip: "omit" }],
		["second to last", { t: "pos", n: -2 }],
		["third to last", { t: "pos", n: -3 }],
		["business days", { t: "dayType", type: "businessDay" }],
		["business day", { t: "dayType", type: "businessDay" }],
		["working days", { t: "dayType", type: "businessDay" }],
		["working day", { t: "dayType", type: "businessDay" }],
		["weekend days", { t: "dayType", type: "weekend" }],
		["weekend day", { t: "dayType", type: "weekend" }],
		["when it is a", { t: "that" }],
		["when it's a", { t: "that" }],
		["that is a", { t: "that" }],
		["of each", { t: "per" }],
		["of every", { t: "per" }],
		["one time", { t: "once" }],
		["weeks starting on", { t: "weekStart" }],
		["weeks start on", { t: "weekStart" }],
	],
	word(word) {
		const simple: Record<string, Token> = {
			daily: { t: "freq", freq: "daily" },
			weekly: { t: "freq", freq: "weekly" },
			fortnightly: { t: "freq", freq: "weekly", interval: 2 },
			monthly: { t: "freq", freq: "monthly" },
			quarterly: { t: "freq", freq: "monthly", interval: 3 },
			yearly: { t: "freq", freq: "yearly" },
			annually: { t: "freq", freq: "yearly" },
			every: { t: "every" },
			each: { t: "every" },
			other: { t: "other" },
			day: { t: "day" },
			days: { t: "unit", freq: "daily" },
			week: { t: "unit", freq: "weekly" },
			weeks: { t: "unit", freq: "weekly" },
			month: { t: "unit", freq: "monthly" },
			months: { t: "unit", freq: "monthly" },
			year: { t: "unit", freq: "yearly" },
			years: { t: "unit", freq: "yearly" },
			last: { t: "pos", n: -1 },
			weekday: { t: "dayType", type: "weekday" },
			weekdays: { t: "dayType", type: "weekday" },
			times: { t: "times" },
			once: { t: "once" },
			until: { t: "until" },
			on: filler,
			the: filler,
			of: filler,
			in: filler,
			and: filler,
			or: filler,
			a: filler,
		};
		const known = simple[word];
		if (known) return known;
		const position = EN_POSITIONS.indexOf(word);
		if (position >= 0) return { t: "pos", n: position + 1 };
		const fromEnd = /^(\w+)-to-last$/.exec(word);
		if (fromEnd) {
			const inner = en.word(fromEnd[1] as string);
			return inner?.t === "pos" && inner.n > 0
				? { t: "pos", n: -inner.n }
				: inner?.t === "ord"
					? { t: "pos", n: -inner.n }
					: null;
		}
		const ordinal = /^(\d+)(st|nd|rd|th)$/.exec(word);
		if (ordinal) return { t: "ord", n: Number(ordinal[1]) };
		const weekday = enName(word, EN_WEEKDAYS);
		if (weekday)
			return { t: "weekday", code: WEEKDAY_CODES[weekday - 1] as WeekdayCode };
		const month = enName(word, EN_MONTHS);
		if (month) return { t: "month", m: month };
		return null;
	},
};

const TR_WEEKDAYS = [
	"pazartesi",
	"salı",
	"çarşamba",
	"perşembe",
	"cuma",
	"cumartesi",
	"pazar",
];
const TR_MONTHS = [
	"ocak",
	"şubat",
	"mart",
	"nisan",
	"mayıs",
	"haziran",
	"temmuz",
	"ağustos",
	"eylül",
	"ekim",
	"kasım",
	"aralık",
];
const TR_POSITIONS = ["ilk", "ikinci", "üçüncü", "dördüncü", "beşinci"];

/** The Turkish name a word starts with, its suffixes aside: "cumaları", "martta". */
const trName = (word: string, names: readonly string[]) => {
	let found = 0;
	names.forEach((name, k) => {
		if (word.startsWith(name) && name.length > (names[found - 1]?.length ?? 0))
			found = k + 1;
	});
	return found;
};

const tr: Language = {
	lower: (text) => text.toLocaleLowerCase("tr-TR"),
	dateOrder: "dayMonth",
	phrases: [
		["yoksa sonraki ayın 1. günü", { t: "skip", skip: "forward" }],
		["yoksa ayın son günü", { t: "skip", skip: "backward" }],
		["yoksa ayın ilk günü", { t: "skip", skip: null }],
		["yalnızca o günün olduğu aylarda", { t: "skip", skip: "omit" }],
		["hafta içi günleri", { t: "dayType", type: "weekday" }],
		["hafta içi gününe", { t: "dayType", type: "weekday" }],
		["hafta içi günü", { t: "dayType", type: "weekday" }],
		["hafta içi", { t: "dayType", type: "weekday" }],
		["hafta sonu günleri", { t: "dayType", type: "weekend" }],
		["hafta sonu gününe", { t: "dayType", type: "weekend" }],
		["hafta sonu günü", { t: "dayType", type: "weekend" }],
		["hafta sonu", { t: "dayType", type: "weekend" }],
		["iş günleri", { t: "dayType", type: "businessDay" }],
		["iş gününe", { t: "dayType", type: "businessDay" }],
		["iş günü", { t: "dayType", type: "businessDay" }],
		["denk gelirse", filler],
		["haftalar", { t: "weekStart" }],
		["başlar", filler],
		["tarihine kadar", { t: "until" }],
		["bir kez", { t: "once" }],
		["bir defa", { t: "once" }],
	],
	word(word) {
		const simple: Record<string, Token> = {
			günlük: { t: "freq", freq: "daily" },
			haftalık: { t: "freq", freq: "weekly" },
			aylık: { t: "freq", freq: "monthly" },
			yıllık: { t: "freq", freq: "yearly" },
			her: { t: "every" },
			gün: { t: "unit", freq: "daily" },
			günde: { t: "unit", freq: "daily", per: true },
			hafta: { t: "unit", freq: "weekly" },
			haftada: { t: "unit", freq: "weekly", per: true },
			haftanın: { t: "unit", freq: "weekly" },
			ay: { t: "unit", freq: "monthly" },
			ayda: { t: "unit", freq: "monthly", per: true },
			ayın: { t: "unit", freq: "monthly" },
			yıl: { t: "unit", freq: "yearly" },
			yılda: { t: "unit", freq: "yearly", per: true },
			yılın: { t: "unit", freq: "yearly" },
			sene: { t: "unit", freq: "yearly" },
			senede: { t: "unit", freq: "yearly", per: true },
			senenin: { t: "unit", freq: "yearly" },
			günü: { t: "day" },
			günleri: { t: "day" },
			son: { t: "pos", n: -1 },
			birinci: { t: "pos", n: 1 },
			sondan: { t: "fromEnd" },
			olan: { t: "that" },
			kez: { t: "times" },
			defa: { t: "times" },
			kadar: { t: "until" },
			bir: filler,
			ve: filler,
			veya: filler,
			ya: filler,
			da: filler,
			ayında: filler,
			aylarında: filler,
			ayının: filler,
		};
		const known = simple[word];
		if (known) return known;
		const position = TR_POSITIONS.indexOf(word);
		if (position >= 0) return { t: "pos", n: position + 1 };
		// "15.", "15'i", "15'inde".
		const ordinal = /^(\d+)(\.|'\p{L}+)$/u.exec(word);
		if (ordinal) return { t: "ord", n: Number(ordinal[1]) };
		const weekday = trName(word, TR_WEEKDAYS);
		if (weekday)
			return { t: "weekday", code: WEEKDAY_CODES[weekday - 1] as WeekdayCode };
		const month = trName(word, TR_MONTHS);
		if (month) return { t: "month", m: month };
		return null;
	},
};

const LANGUAGES = { en, tr };

/** The words of a text as tokens; null when one isn't known. */
function tokens(text: string, language: Language): Token[] | null {
	const words = language
		.lower(text)
		.replace(/[(),;]/g, " ")
		.split(/\s+/)
		.filter(Boolean);
	const result: Token[] = [];
	for (let i = 0; i < words.length;) {
		const phrase = language.phrases.find(([text]) => {
			const parts = text.split(" ");
			return parts.every((part, k) => words[i + k] === part);
		});
		if (phrase) {
			result.push(phrase[1]);
			i += phrase[0].split(" ").length;
			continue;
		}
		const word = words[i] as string;
		i++;
		if (/^\d+$/.test(word)) {
			result.push({ t: "num", n: Number(word) });
			continue;
		}
		const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word);
		if (iso) {
			if (!isValidCivil(Number(iso[1]), Number(iso[2]), Number(iso[3])))
				return null;
			result.push({ t: "date", iso: word });
			continue;
		}
		const token = language.word(word);
		if (!token) return null;
		result.push(token);
	}
	return dates(result, language.dateOrder);
}

/** A date written out ("December 31 2026", "31 Aralık 2026") as one token. */
function dates(list: Token[], order: Language["dateOrder"]): Token[] | null {
	const result: Token[] = [];
	for (let i = 0; i < list.length; i++) {
		const [a, b, c] = [list[i], list[i + 1], list[i + 2]];
		const month = order === "monthDay" ? a : b;
		const day = order === "monthDay" ? b : a;
		if (
			month?.t === "month" &&
			(day?.t === "num" || day?.t === "ord") &&
			c?.t === "num" &&
			c.n >= 1000
		) {
			if (!isValidCivil(c.n, month.m, day.n)) return null;
			const pad = (n: number) => String(n).padStart(2, "0");
			result.push({ t: "date", iso: `${c.n}-${pad(month.m)}-${pad(day.n)}` });
			i += 2;
		} else result.push(a as Token);
	}
	return result;
}

/**
 * A rule from the words a person would use for it, in English (the default) or Turkish
 * (`language: "tr"`): "monthly on the 15th", "every 2 weeks on Monday and Thursday", "the last
 * business day of each month", "her ayın son iş günü", "2 haftada bir cuma günleri, 10 kez".
 * It reads what `describeRule` writes, and the common ways of saying the same.
 *
 * `null` when the text says something it can't read: every word has to mean something in the
 * rule, so "every month except July" is `null`, not "every month". Show the person what was
 * understood (`describeRule` on the result) before saving it.
 *
 * @example
 * ```ts
 * parseRuleText("the last business day of each month");
 * // { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] }
 * parseRuleText("2 haftada bir pazartesi ve perşembe günleri, 10 kez", { language: "tr" });
 * // { freq: "weekly", interval: 2, byWeekday: ["MO", "TH"], count: 10 }
 * parseRuleText("every month except July"); // null
 * ```
 */
export function parseRuleText(
	text: string,
	options?: { language?: "en" | "tr" },
): Rule<string> | null {
	if (typeof text !== "string") return null;
	const language = LANGUAGES[options?.language ?? "en"];
	const list = tokens(text, language);
	if (!list?.length) return null;

	let freq: Frequency | null = null;
	let interval = 1;
	const weekdays: string[] = [];
	const monthDays: number[] = [];
	const months: number[] = [];
	const setPos: number[] = [];
	let dayType: Rule["byDayType"] = null;
	let count: number | null = null;
	let until: string | null = null;
	let skip: Rule["skip"] = null;
	let weekStart: WeekdayCode | null = null;
	let pending: number[] = [];
	// Days given with their month ("1 January"), to tell "1 January and 15 July" from a list.
	const dates: [number, number][] = [];
	// A weekday said without a position or an "every" next to positioned ones ("the first
	// Monday and Friday") could be every Friday or the first one.
	let bareWeekday = false;
	/** "Once a month", "3 times a week", "ayda bir kez": how often, not how many in all. */
	const perPeriod = (first: number, last: number) => {
		const before = list[first - 1];
		const later =
			list[last + 1]?.t === "filler" ? list[last + 2] : list[last + 1];
		return (
			(before?.t === "unit" && before.per === true) ||
			["unit", "every", "per", "day", "freq"].includes(later?.t ?? "")
		);
	};
	/** What the days count within: the frequency's own period, or a month of a yearly rule. */
	const within = (unit: Frequency) => {
		if (freq === null) return setFreq(unit);
		return unit === freq || (freq === "yearly" && unit === "monthly");
	};
	const setFreq = (next: Frequency, n = 1) => {
		if (freq !== null && (freq !== next || interval !== n)) return false;
		freq = next;
		interval = n;
		return true;
	};

	for (let i = 0; i < list.length; i++) {
		const token = list[i] as Token;
		const next = list[i + 1];
		const after = list[i + 2];
		switch (token.t) {
			case "freq":
				if (!setFreq(token.freq, token.interval)) return null;
				break;
			case "every":
				// "every 2 weeks", "every other week", "every month", "every day"; before a
				// weekday or a kind of day ("every Friday") it says nothing more.
				if (next?.t === "num" && after?.t === "unit") {
					if (!setFreq(after.freq, next.n)) return null;
					i += 2;
				} else if (next?.t === "other" && after?.t === "unit") {
					if (!setFreq(after.freq, 2)) return null;
					i += 2;
				} else if (next?.t === "unit") {
					if (!setFreq(next.freq)) return null;
					i++;
				} else if (next?.t === "day") {
					if (!setFreq("daily")) return null;
					i++;
				}
				break;
			case "num":
				// "2 haftada bir", "10 times", "1 Mart".
				if (next?.t === "unit" && language === tr) {
					if (!setFreq(next.freq, token.n)) return null;
					i++;
				} else if (next?.t === "times") {
					if (perPeriod(i, i + 1)) return null;
					count = token.n;
					i++;
				} else if (next?.t === "month") {
					monthDays.push(token.n);
					months.push(next.m);
					dates.push([next.m, token.n]);
					i++;
				} else return null;
				break;
			case "unit":
				// "of each month", "ayın": what the days count within. A frequency already said
				// stays ("Yearly on the 10th of every month").
				if (!within(token.freq)) return null;
				break;
			case "per":
				if (next?.t !== "unit" || !within(next.freq)) return null;
				i++;
				break;
			case "pos":
				pending.push(token.n);
				break;
			case "fromEnd":
				if (next?.t !== "pos" || next.n < 1) return null;
				pending.push(-next.n);
				i++;
				break;
			case "ord": {
				// "the 2nd Friday", "1. ve 3. cuma": numbers that count weekdays or kinds of day
				// are positions, not days of the month.
				let k = i + 1;
				while (list[k]?.t === "ord" || list[k]?.t === "filler") k++;
				const counts = list[k]?.t === "weekday" || list[k]?.t === "dayType";
				if (counts) pending.push(token.n);
				else if (next?.t === "month") {
					monthDays.push(token.n);
					months.push(next.m);
					dates.push([next.m, token.n]);
					i++;
				} else monthDays.push(token.n);
				break;
			}
			case "weekday": {
				// "cuma olan iş günü": a weekday that narrows a kind of day keeps the positions
				// for it.
				let k = i + 1;
				while (list[k]?.t === "weekday") k++;
				const narrows = list[k]?.t === "that";
				if (pending.length && !narrows) {
					for (const n of pending) weekdays.push(`${n}${token.code}`);
					pending = [];
				} else {
					weekdays.push(token.code);
					if (!narrows && list[i - 1]?.t !== "every") bareWeekday = true;
				}
				break;
			}
			case "dayType":
				if (dayType !== null && dayType !== token.type) return null;
				dayType = token.type;
				setPos.push(...pending);
				pending = [];
				break;
			case "day":
				monthDays.push(...pending);
				pending = [];
				break;
			case "month":
				months.push(token.m);
				if (next?.t === "ord") {
					monthDays.push(next.n);
					dates.push([token.m, next.n]);
					i++;
				}
				break;
			case "weekStart":
				if (next?.t !== "weekday") return null;
				weekStart = next.code;
				i++;
				break;
			case "once":
				if (perPeriod(i, i)) return null;
				count = 1;
				break;
			case "until":
				if (next?.t !== "date") return null;
				until = next.iso;
				i++;
				break;
			case "date":
				if (next?.t !== "until") return null;
				until = token.iso;
				i++;
				break;
			case "skip":
				if (token.skip) skip = token.skip;
				break;
			case "that":
			case "filler":
				break;
			default:
				// "times" or "other" on their own.
				return null;
		}
	}
	if (pending.length) return null;
	const positioned = weekdays.some((w) => /^-?\d/.test(w));
	if (positioned && bareWeekday) return null;
	// Several dates of different months and days: a rule would give every month with every day.
	if (
		dates.length > 1 &&
		new Set(dates.map(([m]) => m)).size > 1 &&
		new Set(dates.map(([, d]) => d)).size > 1
	)
		return null;

	const resolved: Frequency | null =
		freq ??
		(months.length && (monthDays.length || positioned || setPos.length)
			? "yearly"
			: monthDays.length || positioned || setPos.length
				? "monthly"
				: weekdays.length
					? "weekly"
					: dayType
						? "daily"
						: count === 1
							? "daily"
							: null);
	if (resolved === null) return null;
	const rule: { -readonly [K in keyof Rule<string>]: Rule<string>[K] } = {
		freq: resolved,
	};
	if (interval !== 1) rule.interval = interval;
	if (weekdays.length) rule.byWeekday = [...new Set(weekdays)] as never;
	if (monthDays.length) rule.byMonthDay = [...new Set(monthDays)];
	if (months.length) rule.byMonth = [...new Set(months)];
	if (dayType) rule.byDayType = dayType;
	if (setPos.length) rule.bySetPos = [...new Set(setPos)];
	if (skip) rule.skip = skip;
	if (weekStart && weekStart !== "MO") rule.weekStart = weekStart;
	if (count !== null) rule.count = count;
	if (until !== null) rule.until = until;
	return validateRule(rule as Rule<unknown>).length ? null : rule;
}
