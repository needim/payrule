import { expect, it, vi } from "vite-plus/test";
import { initialState, reduce, save } from "../src/store.ts";
import { createEntry } from "../src/model.ts";

const today = "2026-02-28";
const bill = createEntry("bill", {
	name: "Rent",
	kind: "expense",
	person: "Can",
	amount: 1000,
	plan: { repeat: "monthly", roll: "preceding", count: null },
	start: today,
});

it("loads the stored ledger, including an intentionally empty one", () => {
	for (const entries of [[], [bill]]) {
		const stored = { entries, holidays: false, lang: "tr" };
		expect(initialState(JSON.stringify(stored), today, "en")).toEqual({
			...stored,
			past: [],
		});
	}
});

it.each([
	[bill, bill],
	[{ ...bill, plan: undefined }],
	[{ ...bill, kind: "other" }],
	[
		{
			...bill,
			series: {
				...bill.series,
				exceptions: [{ date: today, patch: { amount: "12" } }],
			},
		},
	],
])(
	"rejects entries that would corrupt the ledger or crash the editor",
	(...entries) => {
		const result = initialState(JSON.stringify({ entries }), today, "en");
		expect(result.entries).toEqual(initialState(null, today, "en").entries);
	},
);

it("keeps an unreadable stored ledger intact on initial render and settings changes", () => {
	const setItem = vi.fn();
	vi.stubGlobal("localStorage", { setItem });
	try {
		const fallback = initialState("bad-json", today, "tr");
		save(fallback);
		save(reduce(fallback, { type: "lang", lang: "en" }));
		expect(setItem).not.toHaveBeenCalled();
		const edited = reduce(fallback, { type: "replace", entries: [bill] });
		save(edited);
		expect(setItem).toHaveBeenCalledTimes(1);
		expect(
			initialState(setItem.mock.calls[0]?.[1], today, "tr").entries,
		).toEqual([bill]);
	} finally {
		vi.unstubAllGlobals();
	}
});
