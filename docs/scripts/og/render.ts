#!/usr/bin/env node
// Render by hand after changing the card or icon. The generated PNGs are committed.
import { chromium } from "playwright-core";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const publicDir = resolve(here, "../../public");

const mark = (size: number) =>
	`data:text/html,${encodeURIComponent(`<html><body style="margin:0;background:#0a0a0a"><svg width="${size}" height="${size}" viewBox="0 0 32 32"><rect width="32" height="32" rx="${size > 64 ? 0 : 8}" fill="#0a0a0a"/><g transform="translate(4 4) scale(.75)"><rect x="1" y="1" width="30" height="30" rx="7" fill="none" stroke="#ededed" stroke-width="2"/><path d="M11 2v28M21 2v28M2 11h28M2 21h28" stroke="#ededed" stroke-opacity=".45" stroke-width="1.2"/><path d="M21 21h10v4a6 6 0 0 1-6 6h-4z" fill="#ededed"/></g></svg></body></html>`)}`;

const browser = await chromium.launch(
	process.env.CHROME_PATH
		? { executablePath: process.env.CHROME_PATH }
		: { channel: "chrome" },
);
try {
	async function shoot(
		url: string,
		width: number,
		height: number,
		file: string,
	) {
		// Reusing the 32px viewport can leave a stale tile in the 180px icon.
		const page = await browser.newPage({
			viewport: { width, height },
			deviceScaleFactor: 1,
		});
		await page.goto(url);
		await page.evaluate(async () => {
			await document.fonts.ready;
		});
		await page.screenshot({ path: join(publicDir, file) });
		await page.close();
		console.log(`wrote public/${file}`);
	}
	await shoot(pathToFileURL(join(here, "og.html")).href, 1200, 630, "og.png");
	await shoot(mark(32), 32, 32, "favicon-32.png");
	await shoot(mark(180), 180, 180, "apple-touch-icon.png");
} finally {
	await browser.close();
}
