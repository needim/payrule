#!/usr/bin/env node
/**
 * The facts of a release, as JSON, for the `/release` skill and for check.ts. Nothing here is
 * judged or written by a model: the previous version comes from git tags and npm, the API diff
 * from the TypeScript compiler over both builds' declarations, and the behaviour diff from
 * running both builds over the series in corpus.json. Run after `vp pack`.
 *
 *   node scripts/release/facts.ts [--out facts.json] [--previous path/to/unpacked/package]
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildAt, releaseReport } from "./report.ts";
import { previousRelease } from "./versions.ts";

const root = resolve(import.meta.dirname, "../..");
const run = (cmd: string, args: string[], cwd = root): string =>
	execFileSync(cmd, args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();

function hasRef(name: string) {
	const { status, error, stderr } = spawnSync(
		"git",
		["rev-parse", "--quiet", "--verify", name],
		{ cwd: root, encoding: "utf8" },
	);
	if (error) throw error;
	if (status === 1) return false;
	if (status !== 0) throw new Error("Cannot inspect " + name + ": " + stderr);
	return true;
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
	name: string;
};
const current = buildAt(root);
if (!existsSync(current.types) || !existsSync(current.code))
	throw new Error("No build in dist/: run `vp pack` first.");

const {
	values: { previous: localPrevious, out },
} = parseArgs({
	options: { previous: { type: "string" }, out: { type: "string" } },
});
function latestRelease(): { version: string; tag: string } | null {
	if (localPrevious) {
		const { version } = JSON.parse(
			readFileSync(join(localPrevious, "package.json"), "utf8"),
		) as { version: string };
		return { version, tag: `v${version}` };
	}
	const tags = run("git", ["tag", "--list", "v*"]).split("\n");
	let published: Record<string, string> = {};
	try {
		published = Object.fromEntries(
			run("npm", ["dist-tag", "ls", pkg.name])
				.split("\n")
				.map((line) => line.split(": ")),
		);
	} catch (error) {
		const raw = (error as { stderr?: unknown }).stderr;
		const stderr =
			typeof raw === "string"
				? raw
				: Buffer.isBuffer(raw)
					? raw.toString()
					: "";
		if (!stderr.includes("E404"))
			throw new Error(`npm dist-tag ls failed:\n${stderr}`);
	}
	return previousRelease(tags, published);
}
const previous = latestRelease();
const hasHead = hasRef("HEAD");
const range =
	hasHead && previous && hasRef("refs/tags/" + previous.tag)
		? previous.tag + "..HEAD"
		: null;
const commits = hasHead
	? run("git", ["log", range ?? "HEAD", "--format=%H%x1f%s%x1f%an"])
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const [hash = "", subject = "", author = ""] = line.split("\x1f");
				return { hash: hash.slice(0, 12), subject, author };
			})
	: [];
const files = range
	? run("git", ["diff", "--numstat", range])
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const [added = "0", removed = "0", path = ""] = line.split("\t");
				return {
					path,
					added: Number(added) || 0,
					removed: Number(removed) || 0,
				};
			})
	: [];

const history = { package: pkg.name, previous, commits, files };
async function collectFacts() {
	if (localPrevious)
		return releaseReport(history, current, buildAt(localPrevious));
	if (!previous) return releaseReport(history, current, null);
	const dir = mkdtempSync(join(tmpdir(), "payrule-previous-"));
	try {
		const tarball = run(
			"npm",
			["pack", `${pkg.name}@${previous.version}`, "--silent"],
			dir,
		);
		run("tar", ["-xzf", tarball], dir);
		return await releaseReport(history, current, buildAt(join(dir, "package")));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const facts = await collectFacts();
const json = `${JSON.stringify(facts, null, "\t")}\n`;
if (out) writeFileSync(out, json);
else process.stdout.write(json);
