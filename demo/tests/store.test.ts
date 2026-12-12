import { expect, it, vi } from "vite-plus/test";
import {
	DEFAULT_REMINDER,
	initialState,
	load,
	reduce,
	save,
} from "../src/store.ts";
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
			reminder: DEFAULT_REMINDER,
			past: [],
		});
	}
});

it("undoes one ledger change at a time and keeps the current settings", () => {
	const empty = initialState(JSON.stringify({ entries: [] }), today, "en");
	const one = reduce(empty, { type: "put", entry: bill });
	const two = reduce(one, { type: "put", entry: { ...bill, id: "other" } });
	const removed = reduce(two, { type: "remove", id: bill.id });
	const translated = reduce(removed, { type: "lang", lang: "tr" });
	const restored = reduce(translated, { type: "undo" });
	expect(restored.entries).toEqual(two.entries);
	const previous = reduce(restored, { type: "undo" });
	expect(previous.entries).toEqual([bill]);
	const first = reduce(previous, { type: "undo" });
	expect(first).toMatchObject({ entries: [], past: [], lang: "tr" });
	expect(reduce(first, { type: "undo" })).toEqual(first);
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

it("keeps an unreadable ledger intact even after editing or clearing the sample", () => {
	const setItem = vi.fn();
	vi.stubGlobal("localStorage", { setItem });
	try {
		const fallback = initialState("bad-json", today, "tr");
		save(fallback);
		save(reduce(fallback, { type: "lang", lang: "en" }));
		expect(setItem).not.toHaveBeenCalled();
		const edited = reduce(fallback, { type: "replace", entries: [bill] });
		save(edited);
		save(reduce(edited, { type: "remove", id: bill.id }));
		save(reduce(edited, { type: "replace", entries: [] }));
		expect(setItem).not.toHaveBeenCalled();
		// An empty browser still stores edits as usual.
		save(
			reduce(initialState(null, today, "tr"), {
				type: "replace",
				entries: [bill],
			}),
		);
		expect(setItem).toHaveBeenCalledTimes(1);
		expect(
			initialState(setItem.mock.calls[0]?.[1], today, "tr").entries,
		).toEqual([bill]);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("does not write a sample over storage when reading it failed", () => {
	const setItem = vi.fn();
	vi.stubGlobal("navigator", { language: "en" });
	vi.stubGlobal("localStorage", {
		getItem() {
			throw new Error("blocked");
		},
		setItem,
	});
	try {
		const state = load(today);
		save(state);
		save(reduce(state, { type: "put", entry: bill }));
		expect(setItem).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});
