// The household the demo opens with: built with the same edits the app makes, relative to
// today, so there is always something paid, something overdue and something coming.
import type { Engine } from "payrule";
import { addDays, addMonths, monthOf, monthStart } from "./dates.ts";
import { createEntry, type Draft, type Entry, type Plan } from "./model.ts";
import { changeAmount, markPaid } from "./prices.ts";

type Lang = "tr" | "en";

const plan = (
	repeat: Plan["repeat"],
	roll: Plan["roll"] = "none",
	count: number | null = null,
): Plan => ({ repeat, roll, count });

export function seedEntries(
	engine: Engine<string>,
	today: string,
	lang: Lang,
): Entry[] {
	const t = (tr: string, en: string) => (lang === "tr" ? tr : en);
	const month = monthOf(today);
	const back = (months: number, day: string) =>
		`${addMonths(month, -months)}-${day}`;
	const drafts: Draft[] = [
		{
			name: t("Maaş", "Salary"),
			kind: "income",
			amount: 85_000,
			person: "Zeynep",
			start: back(3, "01"),
			plan: plan("lastBusinessDay"),
		},
		{
			name: t("Maaş", "Salary"),
			kind: "income",
			amount: 62_000,
			person: "Can",
			start: back(3, "01"),
			plan: plan("firstBusinessDay"),
		},
		{
			name: t("Kira", "Rent"),
			kind: "expense",
			amount: 28_000,
			person: "Zeynep",
			start: back(3, "01"),
			plan: plan("monthly", "following"),
		},
		{
			name: t("Konut kredisi", "Mortgage"),
			kind: "expense",
			amount: 9_400,
			person: "Can",
			start: back(3, "07"),
			plan: plan("monthly", "following", 10),
		},
		{
			name: t("Elektrik", "Electricity"),
			kind: "expense",
			amount: 1_450,
			person: "Can",
			start: back(3, "18"),
			plan: plan("monthly", "following"),
		},
		{
			name: t("İnternet", "Internet"),
			kind: "expense",
			amount: 640,
			person: "Zeynep",
			start: back(3, "12"),
			plan: plan("monthly"),
		},
		{
			name: t("Ev temizliği", "House cleaning"),
			kind: "expense",
			amount: 1_800,
			person: "Can",
			start: back(1, "03"),
			plan: plan("biweekly"),
		},
		{
			name: t("Kasko", "Car insurance"),
			kind: "expense",
			amount: 21_500,
			person: "Zeynep",
			start: `${addMonths(month, 1)}-15`,
			plan: plan("yearly", "following"),
		},
		{
			name: t("Freelance iş", "Freelance job"),
			kind: "income",
			amount: 18_000,
			person: "Can",
			start: addDays(today, 3),
			plan: plan("once"),
		},
		{
			name: t("Diş tedavisi", "Dentist"),
			kind: "expense",
			amount: 6_500,
			person: "Zeynep",
			start: addDays(today, 6),
			plan: plan("once"),
		},
	];

	return drafts.map((draft, index) => {
		let entry = createEntry(`e${index + 1}`, draft);
		const compiled = engine.compile(entry.series);
		// Everything due until three days ago is paid; one electricity bill was forgotten.
		const due = compiled.between(draft.start, addDays(today, -3), {
			by: "dueDate",
		});
		const forgotten = index === 4 ? due.at(-1)?.originalDate : undefined;
		for (const occurrence of due)
			if (occurrence.originalDate !== forgotten)
				entry = markPaid(engine, entry, occurrence.originalDate, true);
		// The rent went up this month, and it stays up.
		if (index === 2)
			entry = changeAmount(
				engine,
				entry,
				monthStart(month),
				32_000,
				"following",
			);
		// One bill came in higher than usual.
		const bill = index === 4 ? due.at(-2)?.originalDate : undefined;
		if (bill) entry = changeAmount(engine, entry, bill, 1_720, "one");
		return entry;
	});
}
