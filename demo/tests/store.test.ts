import { SERIES_VERSION } from "payrule";
import { expect, it, vi } from "vite-plus/test";
import {
	DEFAULT_REMINDER,
	clearPending,
	initialState,
	keepPending,
	ledgerChanged,
	ledgerOf,
	load,
	reduce,
	save,
} from "../src/store.ts";
import { monthRows, rowOf, totals } from "../src/ledger.ts";
import { draftOf, isLocked, updateEntry } from "../src/entry-form.ts";
import { createEntry, makeEngine, scheduleOf } from "../src/model.ts";
import { canResetOccurrence, resetOccurrence } from "../src/occurrences.ts";
import { markPaid } from "../src/prices.ts";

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

it("does not guess a damaged holiday setting and leave a receipt on the wrong day", () => {
	const date = "2026-05-01";
	const pay = createEntry("pay", {
		...bill,
		start: date,
		kind: "income",
		amount: 6000,
		plan: { repeat: "firstBusinessDay", roll: "none", count: 2 },
	});
	const engine = makeEngine(false);
	const entries = [markPaid(engine, pay, date, true)];
	let stored = JSON.stringify({ entries, holidays: false });
	const setItem = vi.fn();
	vi.stubGlobal("navigator", { language: "en" });
	vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
	try {
		const valid = load(date);
		expect(valid.holidays).toBe(false);
		expect(monthRows(engine, valid.entries, "2026-05", date)).toMatchObject([
			{ occurrence: { originalDate: date }, status: "paid", amount: 6000 },
		]);
		for (const holidays of ["false", 0, null, {}]) {
			stored = JSON.stringify({ entries, holidays });
			const state = load(date);
			expect(state.unreadable).toBe(true);
			expect(save(reduce(state, { type: "replace", entries: [] })).status).toBe(
				"temporary",
			);
		}
		expect(setItem).not.toHaveBeenCalled();
		stored = JSON.stringify({ entries: [pay] });
		const older = load(date);
		expect(older).toMatchObject({ entries: [pay], holidays: true });
		expect(
			monthRows(makeEngine(true), older.entries, "2026-05", date),
		).toMatchObject([{ occurrence: { originalDate: "2026-05-04" } }]);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("does not turn a damaged amount into income or overwrite the ledger", () => {
	const setItem = vi.fn();
	let stored = "";
	vi.stubGlobal("navigator", { language: "en" });
	vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
	try {
		for (const amount of [-100, 0, 0.45, 1e308]) {
			for (const entry of [
				{ ...bill, amount },
				{
					...bill,
					series: {
						...bill.series,
						changes: [{ from: today, patch: { amount } }],
					},
				},
				...["amount", "carriedAmount", "deferredAmount", "paidAmount"].map(
					(key) => ({
						...bill,
						series: {
							...bill.series,
							exceptions: [{ date: today, patch: { [key]: amount } }],
						},
					}),
				),
			]) {
				stored = JSON.stringify({ entries: [entry] });
				const state = load(today);
				expect(state.unreadable).toBe(true);
				expect(save(reduce(state, { type: "replace", entries: [] }))).toEqual({
					status: "temporary",
				});
			}
		}
		expect(setItem).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("retains large whole-lira amounts and a null deferral price in older ledgers", () => {
	const entry = {
		...bill,
		amount: 999_999_999_999,
		series: {
			...bill.series,
			exceptions: [{ date: today, patch: { deferredAmount: null } }],
		},
	};
	expect(
		initialState(JSON.stringify({ entries: [entry] }), today, "en").entries,
	).toEqual([entry]);
});

it("shows the dated anchor even when a same-day schedule was saved after it", () => {
	const engine = makeEngine(false);
	const start = "2026-01-01";
	const from = "2026-02-01";
	const anchor = "2026-02-20";
	const schedule = { from, rule: { freq: "monthly" } };
	const dated = { from, start: anchor };
	for (const changes of [
		[dated, schedule],
		[schedule, dated],
	]) {
		const stored = JSON.stringify({
			entries: [
				{ ...bill, series: { start, rule: { freq: "monthly" }, changes } },
			],
		});
		const [entry] = initialState(stored, today, "en").entries;
		if (!entry || entry.id !== bill.id)
			throw new Error("Expected stored entry");
		expect(
			monthRows(engine, [entry], "2026-02", today).map(
				(row) => row.occurrence.dueDate,
			),
		).toEqual([anchor]);
		expect(scheduleOf(entry, anchor)).toMatchObject({
			start: anchor,
			rule: { freq: "monthly" },
		});
	}
});

it("uses the stored civil day for schedule boundaries, moves and exact due dates", () => {
	const series = {
		start: "2026-01-01T00:00+03:00",
		rule: { freq: "monthly", until: "2026-01-31T00:00Z" },
		until: "+002026-04-30",
		changes: [
			{
				from: "2026-02-01T09:00Z",
				start: "+002026-02-01",
				rule: { freq: "weekly", until: "2026-04-30T23:00-04:00" },
			},
		],
		exceptions: [
			{
				date: "2026-02-01",
				moveTo: "+002026-02-02",
				dueDate: "2026-02-03T10:00Z",
			},
		],
	};
	const state = initialState(
		JSON.stringify({ entries: [{ ...bill, series }] }),
		today,
		"en",
	);
	const [entry] = state.entries;
	if (entry?.id !== bill.id) throw new Error("Expected stored entry");
	expect(entry.series).toMatchObject({
		start: "2026-01-01",
		rule: { until: "2026-01-31" },
		until: "2026-04-30",
		exceptions: [
			{ date: "2026-02-01", moveTo: "2026-02-02", dueDate: "2026-02-03" },
		],
	});
	expect(scheduleOf(entry, "2026-02-01")).toEqual({
		start: "2026-02-01",
		rule: { freq: "weekly", until: "2026-04-30" },
	});
});

it("reads all edits on a payment without rewriting the ledger, then resets only that payment", () => {
	const engine = makeEngine(false);
	const date = "2026-01-01";
	const other = { date: "2026-02-01", patch: { paid: true } };
	const stored = JSON.stringify({
		entries: [
			{
				...bill,
				amount: 250,
				series: {
					version: SERIES_VERSION,
					start: date,
					rule: { freq: "monthly" },
					exceptions: [{ date }, other, { date, patch: { amount: 280 } }],
				},
			},
		],
		lang: "en",
		holidays: false,
		reminder: null,
	});
	const setItem = vi.fn();
	vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
	try {
		const state = load(today);
		const [entry] = state.entries;
		if (!entry || entry.id !== bill.id)
			throw new Error("Expected stored entry");
		expect(rowOf(engine, entry, date, today)).toMatchObject({
			amount: 280,
			ownAmount: true,
		});
		expect(canResetOccurrence(engine, entry, date)).toBe(true);
		const restored = resetOccurrence(engine, entry, date);
		expect(rowOf(engine, restored, date, today)).toMatchObject({
			amount: 250,
			ownAmount: false,
		});
		expect(rowOf(engine, restored, other.date, today)?.status).toBe("paid");
		expect(save(state)).toEqual({ status: "saved", source: stored });
		expect(setItem).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("undoes payment edits without losing imported patch data on reload", () => {
	const engine = makeEngine(false);
	const date = bill.series.start;
	const metadata = { externalId: "invoice-42", tags: ["rent"] };
	const series = {
		...bill.series,
		exceptions: [
			{ date, patch: metadata },
			{ date, moveTo: "2026-03-03", patch: { paid: true, amount: 800 } },
		],
	};
	const [entry] = initialState(
		JSON.stringify({ entries: [{ ...bill, series }], holidays: false }),
		today,
		"en",
	).entries;
	if (entry?.id !== bill.id) throw new Error("Expected stored entry");
	const reset = resetOccurrence(engine, entry, date);
	const [saved] = initialState(
		JSON.stringify({ entries: [reset], holidays: false }),
		today,
		"en",
	).entries;
	if (saved?.id !== bill.id) throw new Error("Expected stored entry");
	expect(saved.series.exceptions).toEqual([{ date, patch: metadata }]);
	expect(rowOf(engine, saved, date, today)).toMatchObject({
		amount: 1000,
		ownAmount: false,
		status: "overdue",
		occurrence: { dueDate: "2026-02-27" },
	});
	expect(canResetOccurrence(engine, saved, date)).toBe(false);
});

it("carries a receipt across a cadence change when stored keys spell the same day differently", () => {
	const engine = makeEngine(false);
	const start = "2026-01-01";
	const date = "2026-02-01";
	const loan = createEntry("loan", {
		...bill,
		amount: 100,
		start,
		plan: { repeat: "monthly", roll: "none", count: 3 },
	});
	const series = {
		...loan.series,
		exceptions: [
			{ date: date + "T00:00+03:00", patch: { amount: 42 } },
			{ date: "+002026-02-01", patch: { paid: true } },
		],
	};
	const state = initialState(
		JSON.stringify({ entries: [{ ...loan, series }], holidays: false }),
		start,
		"en",
	);
	const [entry] = state.entries;
	if (entry?.id !== loan.id) throw new Error("Expected stored loan");
	expect(rowOf(engine, entry, date, start)).toMatchObject({
		status: "paid",
		amount: 42,
		ownAmount: true,
	});
	expect(canResetOccurrence(engine, entry, date)).toBe(true);
	const draft = draftOf(engine, entry, start);
	const weekly = updateEntry(
		engine,
		entry,
		{
			...draft,
			plan: { ...draft.plan, repeat: "weekly" },
		},
		start,
	);
	const saved = initialState(
		JSON.stringify({ entries: [weekly], holidays: false }),
		start,
		"en",
	);
	const january = monthRows(engine, saved.entries, "2026-01", start);
	expect(
		january.map((row) => [row.occurrence.originalDate, row.amount, row.status]),
	).toEqual([
		["2026-01-01", 100, "today"],
		["2026-01-08", 42, "paid"],
		["2026-01-15", 100, "upcoming"],
	]);
	expect(totals(january)).toMatchObject({ expense: 242, spent: 42 });
});

it("a cleared cancellation on a future loan leaves its installment count editable", () => {
	const engine = makeEngine(false);
	const loan = createEntry("loan", {
		...bill,
		start: "2026-03-02",
		plan: { repeat: "weekly", roll: "none", count: 3 },
	});
	const exceptions = [
		{ date: "2026-03-09", cancelled: true },
		{ date: "2026-03-09", cancelled: false },
	];
	const series = { ...loan.series, exceptions };
	const [entry] = initialState(
		JSON.stringify({ entries: [{ ...loan, series }], holidays: false }),
		today,
		"en",
	).entries;
	if (entry?.id !== loan.id) throw new Error("Expected stored loan");
	expect(isLocked(engine, entry, today)).toBe(false);
	const shortened = updateEntry(
		engine,
		entry,
		{
			...draftOf(engine, entry, today),
			plan: { ...loan.plan, count: 2 },
		},
		today,
	);
	expect(
		monthRows(engine, [shortened], "2026-03", today).map(
			(r) => r.occurrence.date,
		),
	).toEqual(["2026-03-02", "2026-03-09"]);
	expect(entry.series.exceptions).toEqual(exceptions);
});

it("empty dated rows leave the first date editable, while a cleared payment policy still locks it", () => {
	const engine = makeEngine(false);
	const start = "2026-03-02";
	const loan = createEntry("loan", {
		...bill,
		start,
		plan: { repeat: "monthly", roll: "none", count: 2 },
	});
	const changes = [
		{ from: start, shift: null, patch: null },
		{ from: start, start: null, patch: {} },
	];
	const series = { ...loan.series, changes };
	const [entry] = initialState(
		JSON.stringify({ entries: [{ ...loan, series }], holidays: false }),
		today,
		"en",
	).entries;
	if (entry?.id !== loan.id) throw new Error("Expected stored loan");
	expect(isLocked(engine, entry, today)).toBe(false);
	const saved = updateEntry(
		engine,
		entry,
		{
			...draftOf(engine, entry, today),
			start: "2026-03-06",
		},
		today,
	);
	expect(engine.issues(saved.series)).toEqual([]);
	expect([...engine.compile(saved.series).originals()]).toEqual([
		"2026-03-06",
		"2026-04-06",
	]);
	const terms = {
		...series,
		changes: [...changes, { from: start, payment: null }],
	};
	expect(isLocked(engine, { ...entry, series: terms }, today)).toBe(true);
	expect(entry.series.changes).toEqual(changes);
});

it("empty rows after a stored restore do not block a holiday switch or strand the receipt", () => {
	const pay = createEntry("pay", {
		...bill,
		start: "2026-05-01",
		plan: { repeat: "firstBusinessDay", roll: "none", count: 2 },
	});
	const receipt = { date: "2026-05-01", patch: { amount: 750, paid: true } };
	const target = "2026-05-04";
	for (const cleared of [
		[],
		[{ date: target, cancelled: false }],
		[
			{ date: target, cancelled: true },
			{ date: target + "T12:00Z", cancelled: false },
			{ date: "+002026-05-04", patch: null },
		],
	]) {
		const series = { ...pay.series, exceptions: [receipt, ...cleared] };
		const state = initialState(
			JSON.stringify({ entries: [{ ...pay, series }], holidays: false }),
			today,
			"en",
		);
		const changed = reduce(state, { type: "holidays", on: true });
		expect(changed.holidays).toBe(true);
		const saved = initialState(JSON.stringify(changed), today, "en");
		const rows = monthRows(makeEngine(true), saved.entries, "2026-05", today);
		expect(rows).toMatchObject([
			{ occurrence: { originalDate: target }, amount: 750, status: "paid" },
		]);
		expect(totals(rows)).toMatchObject({ expense: 750, spent: 750 });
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
				changes: [{ from: today, patch: { paid: true } }],
			},
		},
	],
	[
		{
			...bill,
			series: {
				...bill.series,
				changes: [{ from: today, patch: { deferredTo: "2026-04-28" } }],
			},
		},
	],
	[
		{
			...bill,
			series: {
				...bill.series,
				exceptions: [{ date: today, patch: { paidAmount: "12" } }],
			},
		},
	],
	[
		{
			...bill,
			series: {
				...bill.series,
				exceptions: [{ date: today, patch: { carriedWithOverride: "false" } }],
			},
		},
	],
	[
		{
			...bill,
			series: {
				...bill.series,
				exceptions: [{ date: today, patch: { carriedWhilePaid: "false" } }],
			},
		},
	],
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
		expect(result.unreadable).toBe(true);
		expect(result.entries).toEqual(initialState(null, today, "en").entries);
	},
);

it("keeps an unreadable ledger intact even after editing or clearing the sample", () => {
	const setItem = vi.fn();
	vi.stubGlobal("localStorage", { getItem: () => null, setItem });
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
		expect(ledgerChanged(null)).toBe(false);
		save(state);
		save(reduce(state, { type: "put", entry: bill }));
		expect(setItem).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("recovers a queued edit only over the exact ledger the tab read", () => {
	const source = JSON.stringify({ entries: [bill] });
	let stored = source;
	let pending: string | null = null;
	const setItem = vi.fn();
	vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
	vi.stubGlobal("sessionStorage", {
		getItem: () => pending,
		setItem: (_key: string, value: string) => {
			pending = value;
		},
		removeItem: () => {
			pending = null;
		},
	});
	vi.stubGlobal("navigator", { language: "en" });
	try {
		const draft = reduce(load(today), { type: "lang", lang: "tr" });
		keepPending(draft, source);
		// React can call the initializer twice before committing the page.
		for (let i = 0; i < 2; i++)
			expect(load(today)).toMatchObject({
				source,
				lang: "tr",
				entries: [bill],
			});
		const recovered = load(today);
		const paid = markPaid(makeEngine(true), bill, today, true);
		stored = JSON.stringify({ entries: [paid] });
		expect(load(today)).toMatchObject({ lang: "en", entries: [paid] });
		expect(save(recovered).status).toBe("stale");
		expect(setItem).not.toHaveBeenCalled();
		clearPending();
		keepPending(draft, source);
		expect(pending).toBeNull();
		stored = source;
		expect(load(today).lang).toBe("en");
	} finally {
		vi.unstubAllGlobals();
	}
});

it("ignores a damaged tab copy and tolerates unavailable session storage", () => {
	const stored = JSON.stringify({ entries: [bill] });
	vi.stubGlobal("localStorage", { getItem: () => stored });
	vi.stubGlobal("navigator", { language: "en" });
	try {
		for (const raw of [
			"{",
			JSON.stringify({ source: stored, ledger: "bad" }),
		]) {
			vi.stubGlobal("sessionStorage", { getItem: () => raw });
			expect(load(today).entries).toEqual([bill]);
		}
		const blocked = () => {
			throw new Error("Storage unavailable");
		};
		vi.stubGlobal("sessionStorage", {
			getItem: blocked,
			setItem: blocked,
			removeItem: blocked,
		});
		const state = load(today);
		expect(state.entries).toEqual([bill]);
		keepPending(reduce(state, { type: "lang", lang: "tr" }), stored);
		clearPending();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("refuses a stale tab's settings even if it opened a valid ledger", () => {
	let stored: string | null = JSON.stringify({ entries: [bill] });
	const setItem = vi.fn((_key: string, value: string) => {
		stored = value;
	});
	vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
	vi.stubGlobal("navigator", { language: "en" });
	try {
		const a = load(today);
		const b = load(today);
		expect(ledgerChanged(b.source ?? null)).toBe(false);
		const paid = markPaid(makeEngine(true), bill, today, true);
		const changed = reduce(a, { type: "put", entry: paid });
		const result = save(changed);
		if (result.status !== "saved") throw new Error(result.status);
		expect(ledgerChanged(b.source ?? null)).toBe(true);
		expect(ledgerChanged(result.source)).toBe(false);
		expect(save(reduce(b, { type: "lang", lang: "tr" })).status).toBe("stale");
		expect(load(today).entries).toEqual([paid]);
		expect(setItem).toHaveBeenCalledTimes(1);
		const next = reduce(changed, { type: "lang", lang: "tr" });
		expect(save(next, result.source).status).toBe("saved");
		expect(load(today)).toMatchObject({ lang: "tr", entries: [paid] });
		expect(JSON.parse(stored)).not.toHaveProperty("source");
		for (const other of [
			null,
			"bad",
			JSON.stringify({
				entries: [{ series: { version: SERIES_VERSION + 1 } }],
			}),
		]) {
			stored = other;
			expect(ledgerChanged(result.source)).toBe(true);
			expect(save(reduce(b, { type: "reminder", reminder: null })).status).toBe(
				"stale",
			);
			expect(stored).toBe(other);
		}
	} finally {
		vi.unstubAllGlobals();
	}
});

it("persists defaults with the first edit and protects concurrent receipts and drafts", () => {
	const original = JSON.stringify({ entries: [bill], lang: "en" });
	let stored = original;
	let pending: string | null = null;
	const setItem = vi.fn((_key: string, value: string) => {
		stored = value;
	});
	vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
	vi.stubGlobal("sessionStorage", {
		getItem: () => pending,
		setItem: (_key: string, value: string) => {
			pending = value;
		},
	});
	vi.stubGlobal("navigator", { language: "en" });
	try {
		const clean = load(today);
		const removed = reduce(clean, { type: "remove", id: bill.id });
		const undo = reduce(removed, { type: "undo" });
		for (const state of [clean, undo])
			expect(save(state)).toEqual({ status: "saved", source: original });
		expect(setItem).not.toHaveBeenCalled();

		const changed = reduce(clean, { type: "lang", lang: "tr" });
		keepPending(changed, original);
		const recovered = load(today);
		expect(recovered.lang).toBe("tr");

		const paid = markPaid(makeEngine(true), bill, today, true);
		expect(save(reduce(clean, { type: "put", entry: paid })).status).toBe(
			"saved",
		);
		expect(JSON.parse(stored).reminder).toEqual(DEFAULT_REMINDER);
		expect(save(clean).status).toBe("outdated");
		expect(save(undo).status).toBe("outdated");
		for (const state of [removed, changed, recovered])
			expect(save(state).status).toBe("stale");
		expect(setItem).toHaveBeenCalledTimes(1);
		expect(load(today).entries).toEqual([paid]);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("keeps a pending receipt when another tab only writes the same migration", () => {
	const original = JSON.stringify({ entries: [bill], lang: "en" });
	let stored = original;
	let pending: string | null = null;
	vi.stubGlobal("localStorage", {
		getItem: () => stored,
		setItem: (_key: string, value: string) => {
			stored = value;
		},
	});
	vi.stubGlobal("sessionStorage", {
		getItem: () => pending,
		setItem: (_key: string, value: string) => {
			pending = value;
		},
	});
	vi.stubGlobal("navigator", { language: "en" });
	try {
		for (const reload of ["before", "after", "none"]) {
			stored = original;
			pending = null;
			const first = load(today);
			const second = load(today);
			const paid = markPaid(makeEngine(true), bill, today, true);
			const edit = reduce(second, { type: "put", entry: paid });
			if (reload === "before") keepPending(edit, original);
			// A tab running the previous build still writes defaults on load.
			stored = JSON.stringify(ledgerOf(first));
			expect(JSON.parse(stored).reminder).toEqual(DEFAULT_REMINDER);
			if (reload === "after") keepPending(edit, original);
			const draft = reload === "none" ? edit : load(today);
			expect(draft.entries).toEqual([paid]);
			const result = save(draft);
			if (result.status !== "saved") throw new Error(result.status);
			expect(JSON.parse(stored).entries).toEqual([paid]);
			// A later write must compare against the receipt, even if this tab
			// returns to the prices and settings it originally loaded.
			stored = JSON.stringify({ entries: [], lang: "tr" });
			expect(save(second, result.source).status).toBe("stale");
			expect(JSON.parse(stored).entries).toEqual([]);
		}
	} finally {
		vi.unstubAllGlobals();
	}
});

it("allows a clean tab to reload after undoing its last conflicting edit", () => {
	let stored = JSON.stringify({
		entries: [bill],
		lang: "en",
		holidays: false,
		reminder: null,
	});
	const setItem = vi.fn((_key: string, value: string) => {
		stored = value;
	});
	vi.stubGlobal("localStorage", { getItem: () => stored, setItem });
	vi.stubGlobal("navigator", { language: "en" });
	try {
		const first = load(today);
		const second = load(today);
		const paid = markPaid(makeEngine(false), bill, today, true);
		expect(save(reduce(first, { type: "put", entry: paid })).status).toBe(
			"saved",
		);
		const removed = reduce(second, { type: "remove", id: bill.id });
		expect(save(removed).status).toBe("stale");
		const undo = reduce(removed, { type: "undo" });
		expect(save(undo).status).toBe("outdated");
		// Preferences are not part of Undo. They still need protection.
		const translated = reduce(removed, { type: "lang", lang: "tr" });
		expect(save(reduce(translated, { type: "undo" })).status).toBe("stale");
		expect(setItem).toHaveBeenCalledTimes(1);
		expect(load(today)).toMatchObject({ entries: [paid], lang: "en" });
	} finally {
		vi.unstubAllGlobals();
	}
});

it("reports a failed write and allows retry against the last successful snapshot", () => {
	const setItem = vi.fn().mockImplementationOnce(() => {
		throw new Error("full");
	});
	vi.stubGlobal("localStorage", { getItem: () => null, setItem });
	try {
		const state = reduce(initialState(null, today, "en"), {
			type: "put",
			entry: bill,
		});
		expect(save(state).status).toBe("failed");
		expect(save(state).status).toBe("saved");
		expect(setItem.mock.calls[1]).toEqual(setItem.mock.calls[0]);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("reloads the sample in the selected calendar and keeps both May salaries paid", () => {
	const date = "2026-06-12";
	const before = initialState(
		JSON.stringify({ entries: [bill], holidays: false }),
		date,
		"en",
	);
	const loaded = reduce(before, { type: "sample", today: date });
	expect(reduce(loaded, { type: "undo" }).entries).toEqual([bill]);
	const reopened = initialState(JSON.stringify(loaded), date, "en");
	const salaries = (state: typeof reopened) =>
		monthRows(makeEngine(state.holidays), state.entries, "2026-05", date)
			.filter((row) => row.entry.kind === "income")
			.map((row) => [row.occurrence.dueDate, row.amount, row.status]);
	expect(salaries(reopened)).toEqual([
		["2026-05-01", 62000, "paid"],
		["2026-05-29", 85000, "paid"],
	]);
	const on = reduce(reopened, { type: "holidays", on: true });
	expect(on.holidays).toBe(true);
	expect(salaries(on)).toEqual([
		["2026-05-04", 62000, "paid"],
		["2026-05-26", 85000, "paid"],
	]);
});
