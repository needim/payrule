// Exercise the two built apps in isolated Chrome profiles. Never read a user's ledger.
import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { chromium, type Browser } from "playwright-core";
import { preview, type PreviewServer } from "vite-plus";

let server: PreviewServer;
let browser: Browser;

before(async () => {
	server = await preview({
		configFile: false,
		preview: { host: "127.0.0.1", port: 0 },
	});
	browser = await chromium.launch({ channel: "chrome" });
});

after(async () => {
	await browser?.close();
	await server?.close();
});

async function visit(t: TestContext, path: string) {
	const address = server.httpServer.address();
	assert(address && typeof address === "object");
	const demo = path.startsWith("/demo/");
	const context = await browser.newContext({
		baseURL: `http://127.0.0.1:${address.port}`,
		locale: "en-US",
		timezoneId: "Europe/Istanbul",
		reducedMotion: "reduce",
		viewport: demo ? { width: 390, height: 844 } : { width: 1440, height: 990 },
	});
	const errors: string[] = [];
	context.on("page", (page) =>
		page.on("pageerror", (error) => errors.push(error.message)),
	);
	t.after(async () => {
		await context.close();
		assert.deepEqual(errors, []);
	});
	context.setDefaultTimeout(10_000);
	await context.clock.setFixedTime(new Date("2026-01-01T10:00:00Z"));
	if (demo) {
		await context.addInitScript(() => {
			if (location.pathname !== "/demo/") return;
			const key = "mini-wageso:v1";
			if (localStorage.getItem(key)) return;
			const entry = {
				id: "loan",
				name: "Loan",
				person: "Can",
				kind: "expense",
				amount: 1000,
				plan: { repeat: "monthly", roll: "none", count: 3 },
				series: {
					version: 1,
					calendar: "tr",
					start: "2026-01-05",
					rule: { freq: "monthly", skip: "backward", count: 3 },
				},
			};
			localStorage.setItem(
				key,
				JSON.stringify({
					entries: [entry],
					lang: "en",
					holidays: true,
					reminder: null,
				}),
			);
		});
	}
	const page = await context.newPage();
	await page.goto(path);
	await page.locator(demo ? ".mw-app" : ".ledger-pane").waitFor();
	return page;
}

void test("switching stories at the same step replaces the payment form, including on undo", async (t) => {
	const page = await visit(t, "/playground/#sample=rent");
	const amount = page.getByLabel("Amount", { exact: true });
	await page.getByRole("tab", { name: "Payment" }).click();
	assert.equal(await amount.inputValue(), "₺25.000");
	await page.getByRole("button", { name: "More stories" }).click();
	await page.getByRole("menuitem", { name: "Credit card on the 15th" }).click();
	await page
		.getByRole("heading", { name: "Credit card", exact: true })
		.waitFor();
	assert.equal(await amount.inputValue(), "₺18.000");
	assert(
		await page.getByRole("button", { name: "Save", exact: true }).isDisabled(),
	);
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	assert.equal(await amount.inputValue(), "₺25.000");
});

void test("opening a link in the same tab and reloading preserves the expanded ledger", async (t) => {
	const page = await visit(t, "/playground/#sample=course-fees");
	await page.waitForURL(/#z=/);
	await page.goto("/playground/#sample=rent");
	await page.getByRole("heading", { name: "Rent", exact: true }).waitFor();
	await page.waitForURL(/#z=/);
	const url = page.url();
	await page.getByRole("button", { name: "Show 12 more", exact: true }).click();
	await page.waitForURL((next) => next.href !== url);
	await page.reload();
	const rows = page.locator('tr[tabindex="0"]');
	await rows.nth(29).waitFor();
	assert.equal(await rows.count(), 30);
	await page.getByRole("button", { name: "More stories" }).click();
	await page.getByRole("menuitem", { name: "Credit card on the 15th" }).click();
	await page
		.getByRole("heading", { name: "Credit card", exact: true })
		.waitFor();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await rows.nth(29).waitFor();
	assert.equal(await rows.count(), 30);
});

void test("moving the start warns about the specific rates and schedules that will be removed", async (t) => {
	const page = await visit(t, "/playground/#sample=rent");
	const start = page.locator('input[aria-label="Start date"]');
	const notice = page
		.locator('.schedule [role="status"]')
		.filter({ hasText: "Moving the start" });
	await start.fill("01/06/2026");
	await start.blur();
	await notice.waitFor();
	assert.match(await notice.innerText(), /₺28\.750 rate from 31 May 2026/);
	assert.doesNotMatch(await notice.innerText(), /31 Aug 2026/);
	await start.fill("01/09/2026");
	await start.blur();
	assert.match(await notice.innerText(), /schedule .*31 Aug 2026/);
	await page.getByRole("button", { name: "Reset", exact: true }).click();
	await notice.waitFor({ state: "hidden" });
});

void test("an end before the start blocks the change until corrected", async (t) => {
	const page = await visit(t, "/playground/#sample=course-fees");
	await page.waitForURL(/#z=/);
	const url = page.url();
	await page.locator(".step").first().click();
	await page.waitForURL((next) => next.href !== url);
	const start = page.locator('input[aria-label="Start date"]');
	await start.fill("11/02/2026");
	await start.blur();
	await page.getByText("On date", { exact: true }).click();
	const save = page.getByRole("button", { name: "Update for all occurrences" });
	await page.getByRole("alert").filter({ hasText: "on or after" }).waitFor();
	assert(await save.isDisabled());
	assert.equal(await page.locator('tr[tabindex="0"]').count(), 4);
	const last = page.locator('input[aria-label="Last date"]');
	await last.fill("28/02/2026");
	await last.blur();
	await save.click();
	const dates = page.locator('tr[tabindex="0"] td:nth-child(2) .date');
	assert.deepEqual(await dates.allTextContents(), [
		"Thu, 12 Feb 2026",
		"Thu, 19 Feb 2026",
		"Thu, 26 Feb 2026",
	]);
});

void test("the base schedule and due date previews show when dated changes keep all four payments", async (t) => {
	const page = await visit(t, "/playground/#sample=course-fees");
	await page.waitForURL(/#z=/);
	const form = page.locator(".schedule");
	const save = form.getByRole("button", { name: "Update base schedule" });
	const story = page.locator('.step[aria-current="step"] .step-title');
	for (const edit of ["Once", "Daily", "Grace"]) {
		if (edit === "Grace") {
			const grace = form.getByRole("spinbutton", { name: /Due|Grace period/ });
			await grace.fill("2");
			await grace.blur();
		} else await form.getByText(edit, { exact: true }).click();
		await form.getByText(/All 4 payments keep their dates/).waitFor();
		const before = page.url();
		await save.press("Enter");
		await page.waitForURL((url) => url.href !== before);
		await page.reload();
		await form.getByText(/4 active payments/).waitFor();
		assert.match(
			await page.locator(".entry-head p").innerText(),
			/^Base schedule/,
		);
		assert.equal(
			await story.innerText(),
			edit === "Grace"
				? "Base due date policy updated"
				: "Base schedule updated",
		);
		assert.doesNotMatch(
			await page.locator(".divider-body").first().innerText(),
			/Resumes/,
		);
		assert.deepEqual(await page.locator(".cell-due .date").allTextContents(), [
			"01 Jan 2026",
			"01 Feb 2026",
			"08 Feb 2026",
			"15 Feb 2026",
		]);
	}
});

async function changeSecondPayment(t: TestContext, sample: string) {
	const page = await visit(t, `/playground/#sample=${sample}`);
	await page.waitForURL(/#z=/);
	const url = page.url();
	await page.locator(".step").first().click();
	await page.waitForURL((next) => next.href !== url);
	const rows = page.locator('tr[tabindex="0"]');
	await rows.nth(1).locator(".n").click();
	await page.getByRole("button", { name: /Change schedule from here/ }).click();
	const dialog = page.getByRole("dialog");
	const apply = async () => {
		const before = page.url();
		await dialog.getByRole("button", { name: "Apply from #02" }).click();
		await page.waitForURL((next) => next.href !== before);
		await page.reload();
		await rows.nth(1).waitFor();
	};
	return { page, rows, dialog, apply };
}

for (const [choice, label, count] of [
	["Never", "No end date", 18],
	["On date", "Until 15 Jan 2026", 3],
	["After", "2 payments", 3],
] as const) {
	void test(`the ledger and story name the changed schedule end for ${choice}`, async (t) => {
		const { page, rows, dialog, apply } = await changeSecondPayment(
			t,
			"course-fees",
		);
		if (choice !== "After")
			await dialog.getByText(choice, { exact: true }).click();
		if (choice !== "Never") {
			const until = choice === "On date";
			const input = dialog.locator(
				until
					? 'input[aria-label="Last date"]'
					: 'input[aria-label="Number of occurrences"]',
			);
			await input.fill(until ? "15/01/2026" : "2");
			await input.blur();
		}
		await apply();
		assert.equal(await rows.count(), count);
		assert.equal(
			await page.locator(".divider-body .change").innerText(),
			label,
		);
		assert.equal(
			await page.locator('.step[aria-current="step"] .step-detail').innerText(),
			label,
		);
	});
}

void test("clearing a due date policy marks its starting row and keeps holiday and weekend dates", async (t) => {
	const { page, rows, dialog, apply } = await changeSecondPayment(
		t,
		"phone-installments",
	);
	await dialog.getByText("Next business day", { exact: true }).click();
	await page.getByRole("option", { name: "Keep the date" }).click();
	await apply();
	const marker = rows.getByRole("img", { name: "schedule changed" });
	assert.equal(await marker.count(), 1);
	assert(
		await rows.nth(1).locator('.mark-dot[data-mark="schedule"]').isVisible(),
	);
	assert.deepEqual(
		(await rows.locator(".cell-due .date").allTextContents()).slice(-2),
		["15 Jul 2026", "15 Aug 2026"],
	);
});

for (const change of ["grace", "start", "last interval"]) {
	void test(`a ${change} edit followed by removing a postponement leaves six installments after reload`, async (t) => {
		const page = await visit(t, "/playground/#sample=phone-installments");
		await page.waitForURL(/#z=/);
		const initial = page.url();
		const rows = page.locator('tr[tabindex="0"]');
		if (change === "last interval") {
			await rows.nth(6).locator(".n").click();
			await page
				.getByRole("button", { name: /Change schedule from here/ })
				.click();
			const dialog = page.getByRole("dialog");
			const interval = dialog.getByRole("spinbutton", {
				name: /Every|Interval/,
			});
			await interval.fill("2");
			await interval.blur();
			await dialog.getByRole("button", { name: "Apply from #07" }).click();
		} else {
			const field =
				change === "start"
					? page.locator('input[aria-label="Start date"]')
					: page.getByRole("spinbutton", { name: /Due|Grace period/ });
			await field.fill(change === "start" ? "01/03/2026" : "1");
			await field.blur();
			await page
				.getByRole("button", { name: "Update for all occurrences" })
				.click();
		}
		await page.waitForURL((url) => url.href !== initial);
		const edited = page.url();
		await page.getByRole("button", { name: "Remove step 4" }).click();
		await page.waitForURL((url) => url.href !== edited);
		await page.reload();
		await rows.nth(5).waitFor();
		assert.equal(await rows.count(), 6);
		assert.equal(await rows.getByText("Paid", { exact: true }).count(), 2);
		assert.equal(await rows.getByText("Unpaid", { exact: true }).count(), 4);
		assert.match(await rows.nth(2).innerText(), /15 May 2026/);
		assert.match(await rows.nth(5).innerText(), /15 Aug 2026/);
	});
}

void test("ending a plan warns about receipts before confirmation, and allows backing out", async (t) => {
	const page = await visit(t, "/demo/");
	const next = page.getByRole("button", { name: "Next month" });
	await next.click();
	await next.click();
	await page
		.getByRole("checkbox", { name: /Loan, 5 Mar/ })
		.last()
		.click();
	await page.getByText("₺1,000 paid", { exact: true }).waitFor();
	await page.getByRole("button", { name: "Previous month" }).click();
	await page.locator(".mw-row-open").last().click();
	await page.getByRole("button", { name: "Cancel payment" }).click();
	const warning = page.getByText(
		"Your totals will exclude 1 payment marked paid (₺1,000).",
	);
	await page.getByText("This and following", { exact: true }).click();
	await warning.waitFor();
	await page.getByText("Only this one", { exact: true }).click();
	await warning.waitFor({ state: "hidden" });
	await page.keyboard.press("Escape");
	await page.reload();
	await page.locator(".mw-app").waitFor();
	await next.click();
	await next.click();
	await page.getByText("₺1,000 paid", { exact: true }).waitFor();
});

for (const action of ["Edit entry", "Move date"]) {
	void test(`${action} cannot save the previous date behind invalid or empty input`, async (t) => {
		const page = await visit(t, "/demo/");
		const stored = () =>
			page.evaluate(() => localStorage.getItem("mini-wageso:v1"));
		await page.locator(".mw-row-open").last().click();
		await page.getByRole("button", { name: action }).click();
		const date = page
			.locator('input[data-slot="date-picker-input"]:visible')
			.last();
		const save = page.getByRole("button", { name: "Save", exact: true }).last();
		await date.fill("12/01/2026");
		await date.blur();
		const before = await stored();
		for (const value of ["31/02/2026", ""]) {
			await date.fill(value);
			await date.blur();
			await save.click();
			await page.getByText("Enter a valid date.", { exact: true }).waitFor();
			assert.equal(await date.inputValue(), value);
			assert.equal(await stored(), before);
		}
		await date.fill("17/01/2026");
		await date.blur();
		await save.click();
		await date.waitFor({ state: "hidden" });
		await page.reload();
		await page
			.locator(".mw-row-open")
			.last()
			.getByText(/17 Jan/)
			.waitFor();
	});
}

void test("a rejected grace period cannot make the story unreadable", async (t) => {
	const page = await visit(t, "/playground/#sample=phone-installments");
	await page.waitForURL(/#z=/);
	const url = page.url();
	const grace = page.getByRole("spinbutton", { name: /Due|Grace period/ });
	for (const value of ["3661", "1,5"]) {
		await grace.fill(value);
		await grace.blur();
		assert.equal(await grace.inputValue(), value);
		assert(
			await page
				.getByRole("button", { name: "Update for all occurrences" })
				.isDisabled(),
		);
	}
	await page.getByRole("button", { name: "Reset", exact: true }).click();
	assert.equal(await grace.inputValue(), "0");
	await grace.fill("2");
	await grace.blur();
	const start = page.locator('input[aria-label="Start date"]');
	for (const value of ["31/02/2026", ""]) {
		await start.fill(value);
		await start.blur();
		await page
			.getByRole("button", { name: "Update for all occurrences" })
			.click();
		await page.getByText("Enter a valid date.", { exact: true }).waitFor();
		assert.equal(await start.inputValue(), value);
		assert.equal(await page.locator(".schedule .preview").isVisible(), false);
	}
	await page.getByRole("button", { name: "Reset", exact: true }).click();
	assert.equal(await start.inputValue(), "15/03/2026");
	assert.equal(page.url(), url);
	await page.reload();
	await page.getByRole("heading", { name: "Phone", exact: true }).waitFor();
});

void test("invalid installment counts survive blur and leave the draft editable", async (t) => {
	const page = await visit(t, "/demo/");
	await page.locator(".mw-row-open").last().click();
	await page.getByRole("button", { name: "Edit entry" }).click();
	const count = page.getByRole("spinbutton", { name: "Number of payments" });
	const save = page.getByRole("button", { name: "Save", exact: true });
	for (const value of ["1.5", "1,5", "601"]) {
		await count.fill(value);
		await count.blur();
		assert.equal(await count.inputValue(), value);
		assert(await save.isDisabled());
	}
	await count.fill("4");
	await save.click();
	await page.locator(".mw-row-open").last().getByText("1/4").waitFor();
});

void test("appending a digit edits whole liras in both payment forms", async (t) => {
	const demo = await visit(t, "/demo/");
	await demo.locator(".mw-row-open").last().click();
	await demo.getByRole("button", { name: "Change amount" }).click();
	const playground = await visit(t, "/playground/#sample=phone-installments");
	await playground.getByRole("tab", { name: "Payment" }).click();
	for (const [field, initial, expected] of [
		[demo.getByLabel("New amount"), "1000", "10,000"],
		[playground.getByLabel("Amount", { exact: true }), "4500", "₺45.000"],
	] as const) {
		await field.focus();
		assert.equal(await field.inputValue(), initial);
		await field.press("ArrowRight");
		await field.press("0");
		await field.blur();
		assert.equal(await field.inputValue(), expected);
	}
});

void test("a background tab reports a stale ledger before any write", async (t) => {
	const page = await visit(t, "/demo/");
	const other = await page.context().newPage();
	await other.goto("/demo/");
	await other.locator(".mw-app").waitFor();
	await page
		.getByRole("checkbox", { name: /Loan, 5 Jan/ })
		.last()
		.click();
	await other.getByRole("button", { name: "Reload" }).click();
	await other.getByText("₺1,000 paid", { exact: true }).first().waitFor();
});
