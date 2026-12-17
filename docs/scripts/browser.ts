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

async function visit(
	t: TestContext,
	path: string,
	loan?: object | "sample",
	today = "2026-01-01",
) {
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
	await context.clock.setFixedTime(new Date(`${today}T10:00:00Z`));
	if (demo && loan !== "sample") {
		await context.addInitScript((fixture) => {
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
					entries: [fixture ?? entry],
					lang: "en",
					holidays: true,
					reminder: null,
				}),
			);
		}, loan);
	}
	const page = await context.newPage();
	await page.goto(path);
	const app = demo
		? ".mw-app"
		: path.startsWith("/playground/")
			? ".ledger-pane"
			: ".site-main";
	await page.locator(app).waitFor();
	return page;
}

void test("the mobile docs menu scrolls to section links independently of the page", async (t) => {
	const page = await visit(t, "/api/");
	await page.setViewportSize({ width: 320, height: 568 });
	const rail = page.locator("#site-rail");
	const menu = page.locator(".menu-button");
	await menu.click();
	await rail.waitFor();
	assert.equal(await menu.getAttribute("aria-expanded"), "true");

	await page.mouse.move(160, 380);
	await page.mouse.wheel(0, 3000);
	await page.waitForFunction(() => {
		const rail = document.getElementById("site-rail");
		return rail && rail.scrollTop > 0;
	});
	assert.equal(await page.evaluate(() => window.scrollY), 0);

	const link = rail
		.getByRole("navigation", { name: "On this page" })
		.locator(".site-index-item > a")
		.last();
	const hash = await link.getAttribute("href");
	assert(hash);
	await link.click();
	await rail.waitFor({ state: "hidden" });
	assert.equal(new URL(page.url()).hash, hash);
	assert((await page.evaluate(() => window.scrollY)) > 0);

	await menu.click();
	await page.keyboard.press("Escape");
	await rail.waitFor({ state: "hidden" });
	assert(await menu.evaluate((el) => document.activeElement === el));
});

void test("phone layouts keep the live examples and comparison amounts in view", async (t) => {
	const page = await visit(t, "/editing/");
	await page.setViewportSize({ width: 320, height: 568 });
	await page.evaluate(() => document.fonts.ready);
	const control = page.locator(".try-control").first();
	await control.getByText("no edit", { exact: true }).click();
	assert(
		await control.evaluate(
			(el) => el.getBoundingClientRect().right <= innerWidth,
		),
	);
	assert(
		await page.evaluate(
			() => document.documentElement.scrollWidth === innerWidth,
		),
	);

	for (const [path, selector] of [
		["/", ".example"],
		["/getting-started/", ".example"],
		["/design/", ".rvr-row"],
	] as const) {
		await page.goto(path);
		await page.locator(selector).first().waitFor();
		await page.evaluate(() => document.fonts.ready);
		assert(
			await page
				.locator(selector)
				.evaluateAll((cells) =>
					cells.every(
						(cell) =>
							cell.scrollWidth <= cell.clientWidth &&
							cell.scrollHeight <= cell.clientHeight,
					),
				),
			path,
		);
	}
});

void test("the narrow playground fits its toolbar, payment rows and cash flow", async (t) => {
	const page = await visit(t, "/playground/");
	await page.setViewportSize({ width: 320, height: 568 });
	await page.evaluate(() => document.fonts.ready);
	assert(
		await page.evaluate(
			() => document.documentElement.scrollWidth === innerWidth,
		),
	);
	for (const width of [561, 320]) {
		await page.setViewportSize({ width, height: 568 });
		assert(
			await page
				.locator(".topbar")
				.evaluate((bar) => bar.scrollWidth <= bar.clientWidth),
		);
	}
	await page.getByRole("button", { name: "More stories" }).click();
	await page
		.getByRole("menuitem", { name: "Credit card on the 15th" })
		.waitFor();
	await page.keyboard.press("Escape");

	const row = page.locator(".ledger-table tr[tabindex='0']").first();
	assert(
		await row.evaluate((el) =>
			[...el.querySelectorAll("td:not(.cell-due), .badges")].every(
				(cell) => cell.scrollWidth <= cell.clientWidth,
			),
		),
	);
	assert(await row.evaluate((el) => el.clientHeight < 100));
	await page.locator(".ledger-bar").getByText("Cash flow").click();
	await page.locator(".flow-totals").waitFor();
	assert(
		await page
			.locator(".flow-totals :is(dt, dd)")
			.evaluateAll((items) =>
				items.every((item) => item.scrollWidth <= item.clientWidth),
			),
	);
});

async function firstCourseStep(t: TestContext) {
	const page = await visit(t, "/playground/#sample=course-fees");
	await page.waitForURL(/#z=/);
	const edit = async (action: () => Promise<void>) => {
		const before = page.url();
		await action();
		await page.waitForURL((url) => url.href !== before);
	};
	await edit(() => page.locator(".step").first().click());
	return { page, edit, rows: page.locator('tr[tabindex="0"]') };
}

void test("selecting a visible story step keeps the list in place", async (t) => {
	const page = await visit(t, "/playground/#sample");
	await page.setViewportSize({ width: 1280, height: 600 });
	await page.evaluate(() => document.fonts.ready);
	const list = page.locator(".steps");
	const step = list.locator(".step:not(.step-add)").nth(-2);
	const top = await list.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
		return el.scrollTop;
	});
	assert(top > 0);
	await step.click();
	assert.equal(await step.getAttribute("aria-current"), "step");
	assert.equal(await list.evaluate((el) => el.scrollTop), top);
});

void test("collapsing Stored data gives the story more room and keeps the diff view", async (t) => {
	const page = await visit(t, "/playground/#sample");
	const toggle = page.getByRole("button", { name: "Stored data", exact: true });
	const data = page.locator(".data");
	const full = data.getByText("Full", { exact: true });
	const height = () => page.locator(".steps").evaluate((el) => el.clientHeight);
	const before = await height();
	assert.equal(await toggle.getAttribute("aria-expanded"), "true");
	await full.click();
	await toggle.click();
	await data.locator(".diff").waitFor({ state: "hidden" });
	assert.equal(await toggle.getAttribute("aria-expanded"), "false");
	assert.equal(await full.isVisible(), false);
	assert((await height()) > before);
	await toggle.press("Enter");
	await data.locator(".diff").waitFor();
	assert.equal(await full.getAttribute("aria-checked"), "true");
	assert.equal(await height(), before);
});

void test("the first Today button sits below the sticky header on desktop and phone", async (t) => {
	const { page } = await firstCourseStep(t);
	for (const width of [1440, 390]) {
		await page.setViewportSize({ width, height: 844 });
		const chip = page.locator(".ledger-table .today-chip");
		await chip.waitFor();
		const header = await page
			.locator(".ledger-table thead th")
			.first()
			.boundingBox();
		const button = await chip.boundingBox();
		assert(header && button && button.y >= header.y + header.height);
		await chip.click();
		assert(
			await page
				.locator(".today-control input")
				.evaluate((node) => node === document.activeElement),
		);
	}
});

void test("removing the weekly plan keeps the one-off after reloading a partial edit", async (t) => {
	const { page, edit, rows } = await firstCourseStep(t);
	const form = page.locator(".schedule");
	const option = (name: string) =>
		form.getByText(name, { exact: true }).click();
	const save = () =>
		edit(() =>
			form.getByRole("button", { name: "Update for all occurrences" }).click(),
		);
	await option("Once");
	await save();
	await option("Weekly");
	await option("After");
	await form.locator('input[aria-label="Number of occurrences"]').fill("3");
	await save();
	await form.locator('input[aria-label="Interval"]').fill("2");
	await save();
	assert.equal(await rows.count(), 3);
	await edit(() => page.getByRole("button", { name: "Remove step 3" }).click());
	await page.reload();
	await page.locator(".step-skipped").filter({ hasText: "one-off" }).waitFor();
	assert.equal(await rows.count(), 1);
	assert.match(await rows.innerText(), /01 Jan 2026/);
});

void test("deleting a weekly step keeps the 15th and the receipt after reload", async (t) => {
	const page = await visit(t, "/playground/");
	await page.waitForURL(/#z=/);
	const form = page.locator(".schedule");
	const first = page.locator('tr[tabindex="0"]').first();
	const save = async (action: () => Promise<void>) => {
		const previous = page.url();
		await action();
		await page.waitForURL((url) => url.href !== previous);
	};
	const submit = () =>
		save(() =>
			form.getByRole("button", { name: "Update for all occurrences" }).click(),
		);
	await form.getByText("Weekly", { exact: true }).click();
	await submit();
	await form.getByText("Monthly", { exact: true }).click();
	await form.getByText("Day of month", { exact: true }).click();
	await form
		.locator('[data-slot="select-trigger"]')
		.filter({ hasText: /^1$/ })
		.click();
	await page.getByRole("option", { name: "15", exact: true }).click();
	await submit();
	assert.match(await first.innerText(), /15 Nov 2025/);
	await save(() => first.getByLabel("Paid", { exact: true }).click());
	await save(() => page.getByRole("button", { name: "Remove step 2" }).click());
	await page.reload();
	await first.getByText("Paid", { exact: true }).waitFor();
	assert.match(await first.innerText(), /15 Nov 2025/);
	assert.equal(await page.locator(".step-skipped").count(), 0);
});

void test("the month, paid amount and forecast show the exact sum of large receipts", async (t) => {
	const page = await visit(t, "/demo/", {
		id: "income",
		name: "Payout",
		kind: "income",
		person: "Can",
		amount: Number.MAX_SAFE_INTEGER,
		plan: { repeat: "weekly", roll: "none", count: 2 },
		series: {
			start: "2026-01-01",
			rule: { freq: "weekly", count: 2 },
			exceptions: [
				{ date: "2026-01-01", patch: { paid: true } },
				{ date: "2026-01-08", patch: { amount: 2, paid: true } },
			],
		},
	});
	const total = /9,007,199,254,740,993/;
	assert.match(await page.locator(".mw-card-figure").innerText(), total);
	const paid = page.locator(".mw-progress-note").first();
	assert.match(await paid.innerText(), total);
	await page.evaluate(() => document.fonts.ready);
	for (const width of [390, 320]) {
		await page.setViewportSize({ width, height: 844 });
		assert(await paid.evaluate((note) => note.scrollWidth <= note.clientWidth));
	}
	await page.getByText("Forecast", { exact: true }).click();
	const chart = page.locator(".mw-chart");
	await chart.waitFor();
	assert.match(await page.locator(".mw-card-figure").innerText(), total);
	assert.match((await chart.getAttribute("aria-label")) ?? "", total);
});

void test("reminders label each payment once and infinity fits beside its number", async (t) => {
	const page = await visit(t, "/demo/", "sample", "2026-12-12");
	const cleaning = page.getByRole("button", { name: /House cleaning.*15 Dec/ });
	await cleaning.getByText(/in 3 days/).waitFor();
	assert.equal(await cleaning.count(), 1);
	assert.equal(
		await page.getByRole("heading", { name: /Coming up/ }).count(),
		0,
	);
	const payments = page.getByRole("heading", { name: /^Payments/ });
	assert.match(await payments.innerText(), /109,610/);
	await page.evaluate(() => document.fonts.ready);
	for (const width of [390, 320]) {
		await page.setViewportSize({ width, height: 844 });
		const count = cleaning.locator(".mw-row-count");
		assert.equal(await count.textContent(), "4/");
		const line = await count.boundingBox();
		const icon = await count.locator('svg[aria-label="∞"]').boundingBox();
		assert(line && icon);
		assert(
			icon.x > line.x &&
				icon.y >= line.y &&
				icon.y + icon.height <= line.y + line.height,
		);
	}
	await page.getByRole("checkbox", { name: /House cleaning, 15 Dec/ }).click();
	await cleaning.getByText(/in 3 days/).waitFor({ state: "detached" });
	assert.equal(await cleaning.count(), 1);
	assert.match(await payments.innerText(), /109,610/);

	await page.getByRole("button", { name: "Settings" }).click();
	await page.getByText("Türkçe", { exact: true }).click();
	await page.getByRole("button", { name: "Kapat", exact: true }).click();
	const freelance = page.getByRole("button", { name: /Freelance/ });
	const line = await freelance.locator(".mw-row-sub").boundingBox();
	const reminder = await freelance.getByText(/3 gün sonra/).boundingBox();
	assert(line && reminder);
	assert(reminder.y + reminder.height <= line.y + line.height);
});

void test("a reminder across the month boundary stays outside this month's payments", async (t) => {
	const page = await visit(t, "/demo/", "sample", "2026-01-31");
	const next = page.locator(".mw-group").filter({
		has: page.getByRole("heading", { name: "Next month", exact: true }),
	});
	await next
		.getByRole("button", { name: /Rent.*2 Feb/ })
		.getByText(/in 2 days/)
		.waitFor();
	assert.equal(
		await page.getByRole("button", { name: /Rent.*2 Feb/ }).count(),
		1,
	);
	await page.getByRole("button", { name: "Next month" }).click();
	await page.getByRole("heading", { name: /^Payments/ }).waitFor();
	assert.equal(await next.count(), 0);
	assert.equal(
		await page.getByRole("button", { name: /Rent.*2 Feb/ }).count(),
		1,
	);
});

void test("the next unpaid installment is marked in the month list when no reminder is due", async (t) => {
	const page = await visit(t, "/demo/");
	await page.evaluate(() => {
		const key = "mini-wageso:v1";
		const state = JSON.parse(localStorage.getItem(key) ?? "{}");
		localStorage.setItem(
			key,
			JSON.stringify({ ...state, reminder: { before: 1, unit: "days" } }),
		);
	});
	await page.reload();
	const loan = page.getByRole("button", { name: /Loan.*5 Jan/ });
	await loan.getByText(/· next/).waitFor();
	assert.equal(await loan.count(), 1);
});

void test("the restored original receives a raise after cancelling its replacement", async (t) => {
	const page = await visit(t, "/demo/");
	const button = (name: string) =>
		page.getByRole("button", { name, exact: true });
	const row = (month: string) =>
		page
			.locator(".mw-row-open")
			.filter({ hasText: "5 " + month })
			.last();
	await button("Next month").click();
	await row("Feb").click();
	await button("Pay it at the end").click();
	await button("Move it to the end").click();
	await button("Move it to the end").waitFor({ state: "hidden" });
	await button("Close").click();
	await button("Next month").click();
	await button("Next month").click();
	await row("Apr").click();
	await button("Cancel payment").click();
	await button("Cancel it").click();
	await button("Cancel it").waitFor({ state: "hidden" });
	await button("Close").click();
	await button("Previous month").click();
	await button("Previous month").click();
	await row("Feb").click();
	await button("Restore").click();
	await button("Mark paid").waitFor();
	await button("Close").click();
	await button("Previous month").click();
	await row("Jan").click();
	await button("Change amount").click();
	await page.getByLabel("New amount").fill("1200");
	await page.getByText("This and following", { exact: true }).click();
	await button("Save").click();
	await button("Save").waitFor({ state: "hidden" });
	await button("Close").click();
	await row("Jan").getByText(/1,200/).waitFor();
	await page.reload();
	for (const month of ["Jan", "Feb", "Mar"]) {
		if (month !== "Jan") await button("Next month").click();
		assert.match(
			await row(month).locator(".mw-row-amount").innerText(),
			/1,200/,
		);
	}
	await button("Next month").click();
	await page
		.locator('.mw-row[data-status="cancelled"]')
		.getByText(/5 Apr/)
		.waitFor();
});

void test("a reloaded price change allows restoring the holiday setting and the January installment", async (t) => {
	const page = await visit(t, "/demo/", {
		id: "business",
		name: "Tuition",
		kind: "expense",
		amount: 1000,
		person: "Can",
		plan: { repeat: "firstBusinessDay", count: 3, roll: "none" },
		series: {
			version: 1,
			calendar: "tr",
			start: "2026-01-02",
			rule: {
				freq: "monthly",
				count: 3,
				byDayType: "businessDay",
				bySetPos: [1],
			},
			changes: [{ from: "2026-02-02", patch: { amount: 1500 } }],
		},
	});
	const row = page.getByRole("checkbox", { name: /Tuition, 2 Jan/ }).last();
	await row.waitFor();
	for (const enabled of [false, true]) {
		await page.getByRole("button", { name: "Settings" }).click();
		const toggle = page.getByRole("switch", {
			name: "Turkish public holidays",
		});
		await toggle.press("Space");
		await page.waitForFunction(
			(expected) =>
				JSON.parse(localStorage.getItem("mini-wageso:v1") ?? "{}").holidays ===
				expected,
			enabled,
		);
		await page.reload();
		await page.locator(".mw-app").waitFor();
		assert.equal(await row.isVisible(), enabled);
	}
	await page.getByRole("button", { name: "Next month" }).click();
	await page
		.getByRole("checkbox", { name: /Tuition, 2 Feb/ })
		.last()
		.waitFor();
	assert.match(await page.locator(".mw-app").innerText(), /1,500/);
});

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
	const rows = page.locator('tr[tabindex="0"]');
	assert.equal(await rows.count(), 100);
	const url = page.url();
	await page.getByRole("button", { name: "Show 50 more", exact: true }).click();
	await page.waitForURL((next) => next.href !== url);
	assert.equal(await rows.count(), 150);
	await page.reload();
	await rows.nth(149).waitFor();
	assert.equal(await rows.count(), 150);
	await page.getByRole("button", { name: "More stories" }).click();
	await page.getByRole("menuitem", { name: "Credit card on the 15th" }).click();
	await page
		.getByRole("heading", { name: "Credit card", exact: true })
		.waitFor();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await rows.nth(149).waitFor();
	assert.equal(await rows.count(), 150);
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
	["Never", "No end date", 100],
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

void test("an earlier schedule starts on the same day in the preview, ledger and reloaded story", async (t) => {
	const { page, rows, dialog, apply } = await changeSecondPayment(
		t,
		"phone-installments",
	);
	await dialog
		.locator('[data-slot="select-trigger"]')
		.filter({ hasText: /^15$/ })
		.click();
	await page.getByRole("option", { name: "1", exact: true }).click();
	const boundary = /from 01 Apr 2026/;
	assert.match(await dialog.locator(".summary").innerText(), boundary);
	await apply();
	assert.match(await rows.nth(1).innerText(), /01 Apr 2026/);
	assert.match(
		await page.locator('.step[aria-current="step"] .step-detail').innerText(),
		boundary,
	);
});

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

void test("renaming a bill previews and saves its imported grace period", async (t) => {
	const page = await visit(t, "/demo/", {
		id: "rent",
		name: "Rent",
		person: "Can",
		kind: "expense",
		amount: 1000,
		plan: { repeat: "monthly", roll: "none", count: 2 },
		series: {
			start: "2026-01-05",
			rule: { freq: "monthly", count: 2 },
			payment: { grace: 3 },
		},
	});
	await page.locator(".mw-row-open").first().click();
	await page.getByRole("button", { name: "Edit entry" }).click();
	const form = page.locator(".mw-form");
	await form.getByRole("textbox", { name: "Name", exact: true }).fill("Flat");
	await form.getByText("due 8 Jan", { exact: true }).waitFor();
	await form.getByText("due 8 Feb", { exact: true }).waitFor();
	// Another tab can still hold the write lock when the new row is visible.
	const other = await page.context().newPage();
	await other.goto("/");
	await other.evaluate(
		() =>
			new Promise<void>((ready) => {
				void navigator.locks.request(
					"mini-wageso:v1",
					() => new Promise<void>(() => ready()),
				);
			}),
	);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	const row = page.getByRole("button", { name: /Flat.*8 Jan/ });
	await row.waitFor();
	assert.equal(await page.getByText("Saved", { exact: true }).count(), 0);
	const storedName = () =>
		page.evaluate(
			() =>
				JSON.parse(localStorage.getItem("mini-wageso:v1") ?? "{}").entries[0]
					.name,
		);
	assert.equal(await storedName(), "Rent");
	await page.reload();
	await page.locator(".mw-row-open").first().waitFor();
	assert.equal(await row.count(), 1);
	assert.equal(await storedName(), "Rent");
	await other.close();
	await page.waitForFunction(
		() =>
			JSON.parse(localStorage.getItem("mini-wageso:v1") ?? "{}").entries[0]
				.name === "Flat",
	);
	await page.reload();
	await row.waitFor();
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

void test("a tab opening an older ledger can reload a concurrent receipt", async (t) => {
	const first = await visit(t, "/demo/");
	const key = "mini-wageso:v1";
	// Hold the write lock until the second tab has read the old shape.
	await first.evaluate(
		(key) =>
			new Promise<void>((ready) => {
				void navigator.locks.request(key, async () => {
					const { entries } = JSON.parse(localStorage.getItem(key) ?? "{}");
					localStorage.setItem(key, JSON.stringify({ entries, lang: "en" }));
					ready();
					await new Promise<void>((done) =>
						window.addEventListener("receipt", () => done(), { once: true }),
					);
					entries[0].series.exceptions = [
						{ date: "2026-01-05", patch: { paid: true } },
					];
					localStorage.setItem(key, JSON.stringify({ entries, lang: "en" }));
				});
			}),
		key,
	);
	const other = await first.context().newPage();
	await other.goto("/demo/");
	await other.locator(".mw-row-open").first().waitFor();
	await first.evaluate(() => window.dispatchEvent(new Event("receipt")));
	await other.evaluate((key) => navigator.locks.request(key, () => {}), key);
	const reload = other.getByRole("button", { name: "Reload" });
	await reload.press("Enter");
	await other.getByText("₺1,000 paid", { exact: true }).first().waitFor();
});

void test("undoing a conflicting payment lets the tab reload the other receipt", async (t) => {
	const page = await visit(t, "/demo/");
	const other = await page.context().newPage();
	await other.goto("/demo/");
	await other.getByRole("button", { name: "Next month" }).click();
	const february = other.getByRole("checkbox", { name: /Loan, 5 Feb/ }).last();
	await february.waitFor();
	await page
		.getByRole("checkbox", { name: /Loan, 5 Jan/ })
		.last()
		.click();
	const reload = other.getByRole("button", { name: "Reload" });
	await reload.waitFor();
	await february.click();
	await other.getByText("Not saved", { exact: true }).waitFor();
	assert.equal(await reload.count(), 0);
	await other.getByRole("button", { name: "Undo", exact: true }).click();
	await reload.click();
	await other.getByText("₺1,000 paid", { exact: true }).first().waitFor();
	await other.getByRole("button", { name: "Next month" }).click();
	await february.waitFor();
	assert.equal(await february.isChecked(), false);
});

void test("the conflict clears when both tabs end up with the same receipt", async (t) => {
	const first = await visit(t, "/demo/");
	const other = await first.context().newPage();
	await other.goto("/demo/");
	await other.getByRole("button", { name: "Next month" }).click();
	await first
		.getByRole("checkbox", { name: /Loan, 5 Jan/ })
		.last()
		.click();
	await other.getByRole("button", { name: "Reload" }).waitFor();
	await other
		.getByRole("checkbox", { name: /Loan, 5 Feb/ })
		.last()
		.click();
	const stale = other.getByText(/This tab is unsaved/);
	await stale.waitFor();
	await first.getByRole("button", { name: "Undo", exact: true }).click();
	await first.getByRole("button", { name: "Next month" }).click();
	await first
		.getByRole("checkbox", { name: /Loan, 5 Feb/ })
		.last()
		.click();
	await other.waitForFunction(() => {
		const { entries } = JSON.parse(
			localStorage.getItem("mini-wageso:v1") ?? "{}",
		);
		return entries[0].series.exceptions?.[0]?.date === "2026-02-05";
	});
	await stale.waitFor({ state: "hidden" });
	assert.equal(await other.getByRole("button", { name: "Reload" }).count(), 0);
	await other.getByRole("button", { name: "Next month" }).click();
	await other
		.getByRole("checkbox", { name: /Loan, 5 Mar/ })
		.last()
		.click();
	await first.getByRole("button", { name: "Reload" }).waitFor();
});
