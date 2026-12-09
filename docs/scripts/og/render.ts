#!/usr/bin/env node
/**
 * Renders og.html beside this file to docs/public/og.png (1200×630) and the mark to the PNG
 * icons (favicon-32.png, apple-touch-icon.png), with a local Chrome over the DevTools pipe.
 * Run by hand after changing the image or the mark; the PNGs are committed. Set CHROME_PATH
 * when Chrome isn't in /Applications.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const publicDir = resolve(here, "../../public");
const chrome =
	process.env.CHROME_PATH ??
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const browser = spawn(
	chrome,
	[
		"--headless=new",
		`--user-data-dir=${mkdtempSync(join(tmpdir(), "og-"))}`,
		"--remote-debugging-pipe",
		"--hide-scrollbars",
		"about:blank",
	],
	{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);
const [, , , input, output] = browser.stdio as unknown as [
	null,
	null,
	null,
	NodeJS.WritableStream,
	NodeJS.ReadableStream,
];
const pending = new Map<number, (result: Record<string, unknown>) => void>();
let id = 0;
let buffer = "";
output.on("data", (chunk: Buffer) => {
	buffer += chunk.toString("utf8");
	let at: number;
	while ((at = buffer.indexOf("\0")) >= 0) {
		const message = JSON.parse(buffer.slice(0, at)) as {
			id?: number;
			result?: Record<string, unknown>;
		};
		buffer = buffer.slice(at + 1);
		if (message.id !== undefined)
			pending.get(message.id)?.(message.result ?? {});
	}
});
let session: string | undefined;
const send = (method: string, params: object = {}, inSession = true) =>
	new Promise<Record<string, unknown>>((done) => {
		id += 1;
		pending.set(id, done);
		input.write(
			`${JSON.stringify({ id, method, params, ...(inSession && session ? { sessionId: session } : {}) })}\0`,
		);
	});
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const { targetId } = await send(
	"Target.createTarget",
	{ url: "about:blank" },
	false,
);
session = (
	await send("Target.attachToTarget", { targetId, flatten: true }, false)
).sessionId as string;
await send("Page.enable");

async function shoot(
	html: string,
	width: number,
	height: number,
	file: string,
) {
	await send("Emulation.setDeviceMetricsOverride", {
		width,
		height,
		deviceScaleFactor: 1,
		mobile: false,
	});
	await send("Page.navigate", { url: html });
	await sleep(1200); // fonts
	const shot = await send("Page.captureScreenshot", {
		format: "png",
		clip: { x: 0, y: 0, width, height, scale: 1 },
	});
	writeFileSync(
		join(publicDir, file),
		Buffer.from(shot.data as string, "base64"),
	);
	console.log(`wrote public/${file}`);
}

await shoot(pathToFileURL(join(here, "og.html")).href, 1200, 630, "og.png");

// The mark on its tile, as the favicon draws it.
const mark = (size: number) =>
	`data:text/html,${encodeURIComponent(`<html><body style="margin:0;background:#0a0a0a"><svg width="${size}" height="${size}" viewBox="0 0 32 32"><rect width="32" height="32" rx="${size > 64 ? 0 : 8}" fill="#0a0a0a"/><g transform="translate(4 4) scale(.75)"><rect x="1" y="1" width="30" height="30" rx="7" fill="none" stroke="#ededed" stroke-width="2"/><path d="M11 2v28M21 2v28M2 11h28M2 21h28" stroke="#ededed" stroke-opacity=".45" stroke-width="1.2"/><path d="M21 21h10v4a6 6 0 0 1-6 6h-4z" fill="#ededed"/></g></svg></body></html>`)}`;
await shoot(mark(32), 32, 32, "favicon-32.png");
await shoot(mark(180), 180, 180, "apple-touch-icon.png");

browser.kill();
