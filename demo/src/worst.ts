// Development only: the app's data swapped for its worst realistic cases, to see what the
// layout does with them. `?data=worst` (or `empty`, `one`, `many`) picks a set; nothing is read from or written to storage
// while one is on. `main.tsx` only reaches this file under `import.meta.env.DEV`.
import type { Engine } from "payrule";
import { addDays, addMonths, inMonth, monthOf } from "./dates.ts";
import { createEntry, type Draft, type Entry, type Plan } from "./model.ts";
import { cancelOccurrence, moveOccurrence } from "./occurrences.ts";
import { changeAmount, markPaid } from "./prices.ts";

const DATASETS = ["demo", "worst", "empty", "one", "many"] as const;
type Dataset = (typeof DATASETS)[number];

export const datasetOf = (search: string): Dataset => {
	const asked = new URLSearchParams(search).get("data");
	return DATASETS.find((name) => name === asked) ?? "demo";
};

const plan = (
	repeat: Plan["repeat"],
	roll: Plan["roll"] = "none",
	count: number | null = null,
): Plan => ({ repeat, roll, count });

function worst(engine: Engine<string>, today: string): Entry[] {
	const month = monthOf(today);
	const back = (months: number, day: string) =>
		`${addMonths(month, -months)}-${day}`;
	const previous = inMonth(today, addMonths(month, -1));
	const drafts: Draft[] = [
		// Long, hyphenated, diacritics; a loan nobody has paid; an amount with a fraction.
		{
			name: "Aleksandra Wiśniewska-Kowalczyk – İngilizce kursu taksiti (2. kur)",
			kind: "expense",
			amount: 12_345_678.9,
			person: "Zeynep",
			start: back(5, "07"),
			plan: plan("monthly", "following", 12),
		},
		// One word the browser can't break; ten digits.
		{
			name: "Benachrichtigungseinstellungen-Jahresabonnement",
			kind: "expense",
			amount: 1_231_333_123,
			person: "Can",
			start: back(2, "11"),
			plan: plan("monthly"),
		},
		// One letter, one lira, the longest count the form takes (600).
		{
			name: "J",
			kind: "income",
			amount: 1,
			person: "Zeynep",
			start: addDays(today, -7 * 156),
			plan: plan("weekly", "none", 600),
		},
		// An emoji for a name, nothing for an amount, due today.
		{
			name: "🦊",
			kind: "expense",
			amount: 0,
			person: "Can",
			// If last month lacked this day, anchor one month earlier.
			start:
				previous.slice(8) === today.slice(8)
					? previous
					: back(2, today.slice(8)),
			plan: plan("monthly"),
		},
		// Stacked diacritics; a float that isn't what it looks like.
		{
			name: "Đặng Thị Ngọc Hân",
			kind: "income",
			amount: 0.1 + 0.2,
			person: "Zeynep",
			start: addDays(today, -28),
			plan: plan("biweekly"),
		},
		// Right-to-left.
		{
			name: "نور الهدى عبد الرحمن – إيجار",
			kind: "expense",
			amount: 28_000,
			person: "Zeynep",
			start: back(3, "01"),
			plan: plan("monthly", "following"),
		},
		// Markup as text; twelve digits.
		{
			name: "<b>Kira</b> &amp; aidat **yeni**",
			kind: "expense",
			amount: 999_999_999_999,
			person: "Can",
			start: back(3, "20"),
			plan: plan("monthly", "following"),
		},
		// Two entries nothing tells apart.
		{
			name: "Maaş",
			kind: "income",
			amount: 85_000,
			person: "Zeynep",
			start: back(3, "01"),
			plan: plan("lastBusinessDay"),
		},
		{
			name: "Maaş",
			kind: "income",
			amount: 85_000,
			person: "Zeynep",
			start: back(3, "01"),
			plan: plan("lastBusinessDay"),
		},
		// A person the app has no picture for (stored data is only checked for its series).
		{
			name: "Kira payı",
			kind: "income",
			amount: 14_000,
			person: "Konstantin Oberhauser-Wettstein",
			start: back(3, "05"),
			plan: plan("monthly"),
		},
		// A leap day, yearly.
		{
			name: "Kasko",
			kind: "expense",
			amount: 21_500,
			person: "Zeynep",
			start: "2024-02-29",
			plan: plan("yearly", "following"),
		},
		// Three years late.
		{
			name: "Eski borç",
			kind: "expense",
			amount: 4_250,
			person: "Can",
			start: addDays(today, -1100),
			plan: plan("once"),
		},
		// Twelve bills on one day.
		...[
			"Aidat",
			"Su",
			"Doğalgaz",
			"Telefon",
			"Spor salonu",
			"Okul servisi",
			"Bulut depolama",
			"Müzik aboneliği",
			"Dizi aboneliği",
			"Sigorta",
			"Kredi kartı asgari ödeme",
			"Otopark",
		].map((name, i): Draft => ({
			name,
			kind: "expense",
			amount: 150 + i * 975,
			person: i % 2 ? "Can" : "Zeynep",
			start: back(1, "15"),
			plan: plan("monthly"),
		})),
	];
	return drafts.map((draft, index) => {
		let entry = createEntry(`w${index + 1}`, draft);
		const compiled = engine.compile(entry.series);
		const due = compiled.between(draft.start, today, { by: "dueDate" });
		const last = due.at(-1)?.originalDate;
		// The long loan: its last payment moved and changed, so one row has every mark.
		if (index === 0 && last) {
			entry = moveOccurrence(engine, entry, last, addDays(today, -2));
			entry = changeAmount(engine, entry, last, 98_765_432.1, "one");
		}
		// The twelve-digit one: this month's cancelled, the ones before paid.
		if (index === 6) {
			for (const occurrence of due.slice(0, -1))
				entry = markPaid(engine, entry, occurrence.originalDate, true);
			if (last) entry = cancelOccurrence(engine, entry, last, "one");
		}
		// The salaries were paid.
		if (index === 7 || index === 8)
			for (const occurrence of due)
				entry = markPaid(engine, entry, occurrence.originalDate, true);
		return entry;
	});
}

function many(today: string): Entry[] {
	const month = monthOf(today);
	return Array.from({ length: 400 }, (_, i) =>
		createEntry(`m${i}`, {
			name: `Abonelik ${i + 1}`,
			kind: i % 9 ? "expense" : "income",
			amount: 100 + ((i * 7919) % 9000),
			person: i % 2 ? "Can" : "Zeynep",
			start: `${addMonths(month, -2)}-${String((i % 28) + 1).padStart(2, "0")}`,
			plan: plan(i % 5 ? "monthly" : "weekly"),
		}),
	);
}

export function dataset(
	name: Dataset,
	engine: Engine<string>,
	today: string,
): Entry[] | null {
	switch (name) {
		case "demo":
			return null;
		case "worst":
			return worst(engine, today);
		case "empty":
			return [];
		case "one":
			return [
				createEntry("o1", {
					name: "Jo",
					kind: "income",
					amount: 1,
					person: "Can",
					start: today,
					plan: plan("once"),
				}),
			];
		case "many":
			return many(today);
	}
}
