#!/usr/bin/env node
/**
 * The facts of a release, as JSON, for the `/release` skill and for check.ts. Nothing here is
 * judged or written by a model: the previous version comes from git tags and npm, the API diff
 * from the TypeScript compiler over both builds' declarations, and the behaviour diff from
 * running both builds over the series in corpus.json. Run after `vp pack`.
 *
 *   node scripts/release/facts.ts [--out facts.json] [--previous path/to/unpacked/package]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

type Bump = "initial" | "patch" | "minor" | "major";

interface Facts {
	package: string;
	previous: { version: string; tag: string } | null;
	commits: { hash: string; subject: string; author: string }[];
	files: { path: string; added: number; removed: number }[];
	api: {
		added: { name: string; declaration: string }[];
		removed: { name: string; declaration: string }[];
		changed: { name: string; before: string; after: string }[];
	};
	behaviour: {
		checked: boolean;
		reason?: string;
		series: number;
		/** Corpus series this build throws on: the corpus or the build is broken. */
		errors: string[];
		changed: {
			series: string;
			count: number;
			examples: { originalDate: string; before: string; after: string }[];
		}[];
	};
	minimumBump: Bump;
	allowedIdentifiers: string[];
}

const root = resolve(import.meta.dirname, "../..");
const run = (cmd: string, args: string[], cwd = root): string =>
	execFileSync(cmd, args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
const tryRun = (cmd: string, args: string[]): string | null => {
	try {
		return run(cmd, args);
	} catch {
		return null;
	}
};

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
	name: string;
};
const builtTypes = join(root, "dist/index.d.ts");
const builtCode = join(root, "dist/index.js");
if (!existsSync(builtTypes) || !existsSync(builtCode))
	throw new Error("No build in dist/: run `vp pack` first.");

// --- The previous release: the latest v* tag, which npm must agree with. ---------------------
// `--previous <dir>` compares with a local unpacked package instead (dist/ and package.json),
// to try the scripts before anything is on npm.

const flag = (name: string) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : undefined;
};
const localPrevious = flag("previous");

function latestRelease(): { version: string; tag: string } | null {
	if (localPrevious) {
		const { version } = JSON.parse(
			readFileSync(join(localPrevious, "package.json"), "utf8"),
		) as { version: string };
		return { version, tag: `v${version}` };
	}
	const tag =
		tryRun("git", ["tag", "--list", "v*", "--sort=-v:refname"])?.split(
			"\n",
		)[0] || null;
	let published: string | null = null;
	try {
		published = run("npm", ["view", pkg.name, "version"]) || null;
	} catch (error) {
		const raw = (error as { stderr?: unknown }).stderr;
		const stderr =
			typeof raw === "string"
				? raw
				: Buffer.isBuffer(raw)
					? raw.toString()
					: "";
		if (!stderr.includes("E404"))
			throw new Error(`npm view failed:\n${stderr}`);
	}
	if (tag && published && tag !== `v${published}`)
		throw new Error(
			`The latest tag ${tag} and npm's ${published} disagree; fix that first.`,
		);
	if (tag && !published)
		throw new Error(
			`${tag} is tagged but ${pkg.name} isn't on npm: a release half-failed.`,
		);
	if (!tag && published)
		throw new Error(
			`${pkg.name}@${published} is on npm but there's no v${published} tag.`,
		);
	return tag && published ? { version: published, tag } : null;
}
const previous = latestRelease();
const tagged =
	previous !== null &&
	tryRun("git", ["rev-parse", "--verify", `refs/tags/${previous.tag}`]) !==
		null;

// --- Commits and files since then. -----------------------------------------------------------

const hasHead = tryRun("git", ["rev-parse", "--verify", "HEAD"]) !== null;
const range = previous && tagged ? [`${previous.tag}..HEAD`] : ["HEAD"];
const commits = hasHead
	? (tryRun("git", ["log", ...range, "--format=%H%x1f%s%x1f%an"]) ?? "")
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				const [hash = "", subject = "", author = ""] = line.split("\x1f");
				return { hash: hash.slice(0, 12), subject, author };
			})
	: [];
const files =
	previous && tagged
		? (tryRun("git", ["diff", "--numstat", `${previous.tag}..HEAD`]) ?? "")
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

// --- The previous build, unpacked from npm. --------------------------------------------------

let previousDir: string | null = localPrevious ?? null;
if (previous && !previousDir) {
	const dir = mkdtempSync(join(tmpdir(), "payrule-previous-"));
	const tarball = run(
		"npm",
		["pack", `${pkg.name}@${previous.version}`, "--silent"],
		dir,
	);
	run("tar", ["-xzf", tarball], dir);
	previousDir = join(dir, "package");
}

// --- The public API: every export's declaration, from the compiler. --------------------------

/** Declarations without comments or layout, so only real changes differ. */
const normalize = (text: string) =>
	text
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\/\/[^\n]*/g, "")
		.replace(/\s+/g, " ")
		.replace(/\s*([{}();,:<>=|&?[\]])\s*/g, "$1")
		.replace(/;}/g, "}")
		.trim();

function exportsOf(file: string): Map<string, string> {
	const program = ts.createProgram([file], {
		noEmit: true,
		skipLibCheck: true,
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
	});
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(file);
	const moduleSymbol = source && checker.getSymbolAtLocation(source);
	if (!moduleSymbol) throw new Error(`No module in ${file}`);
	const result = new Map<string, string>();
	for (const symbol of checker.getExportsOfModule(moduleSymbol)) {
		const target =
			symbol.flags & ts.SymbolFlags.Alias
				? checker.getAliasedSymbol(symbol)
				: symbol;
		const text = (target.declarations ?? [])
			.map((d) => normalize(d.getText()))
			.join("\n");
		result.set(symbol.getName(), text);
	}
	return result;
}

const after = exportsOf(builtTypes);
const before = previousDir
	? exportsOf(join(previousDir, "dist/index.d.ts"))
	: new Map();
const api: Facts["api"] = { added: [], removed: [], changed: [] };
if (previousDir) {
	for (const [name, declaration] of after)
		if (!before.has(name)) api.added.push({ name, declaration });
	for (const [name, declaration] of before) {
		const now = after.get(name);
		if (now === undefined) api.removed.push({ name, declaration });
		else if (now !== declaration)
			api.changed.push({ name, before: declaration, after: now });
	}
}

// --- Behaviour: both builds over the corpus, occurrence by occurrence. -----------------------

interface Corpus {
	calendar: { weekendDays: number[]; holidays: string[] };
	series: {
		name: string;
		series: { start: string } & Record<string, unknown>;
	}[];
}
interface Build {
	createEngine(options: unknown): {
		compile(series: unknown): {
			between(from: string, to: string): Record<string, unknown>[];
		};
	};
}
const corpus = JSON.parse(
	readFileSync(join(import.meta.dirname, "corpus.json"), "utf8"),
) as Corpus;

/** Each occurrence as one line, keyed by its original date; or the error the build threw. */
function occurrences(build: Build, series: Corpus["series"][number]["series"]) {
	try {
		const engine = build.createEngine({
			calendars: { default: corpus.calendar },
		});
		const to = `${Number(series.start.slice(0, 4)) + 3}-12-31`;
		const lines = new Map<string, string>();
		for (const o of engine.compile(series).between(series.start, to))
			lines.set(
				String(o.originalDate),
				`date ${String(o.date)}, due ${String(o.dueDate)}${o.patch ? `, patch ${JSON.stringify(o.patch)}` : ""}`,
			);
		return lines;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

const load = async (file: string) =>
	(await import(pathToFileURL(file).href)) as Build;
const now = await load(builtCode);
const behaviour: Facts["behaviour"] = {
	checked: false,
	series: corpus.series.length,
	changed: [],
	// The corpus must run on this build, first release or not.
	errors: corpus.series.flatMap(({ name, series }) => {
		const result = occurrences(now, series);
		return typeof result === "string" ? [`${name}: ${result}`] : [];
	}),
};
if (!previousDir) behaviour.reason = "First release: nothing to compare with.";
else {
	const old = await load(join(previousDir, "dist/index.js"));
	behaviour.checked = true;
	for (const { name, series } of corpus.series) {
		const a = occurrences(old, series);
		const b = occurrences(now, series);
		const examples: Facts["behaviour"]["changed"][number]["examples"] = [];
		let count = 0;
		if (typeof a === "string" || typeof b === "string") {
			if (a !== b) {
				count = 1;
				examples.push({
					originalDate: "",
					before:
						typeof a === "string" ? `throws: ${a}` : `${a.size} occurrences`,
					after:
						typeof b === "string" ? `throws: ${b}` : `${b.size} occurrences`,
				});
			}
		} else {
			for (const key of new Set([...a.keys(), ...b.keys()])) {
				const x = a.get(key) ?? "none";
				const y = b.get(key) ?? "none";
				if (x === y) continue;
				count++;
				if (examples.length < 5)
					examples.push({ originalDate: key, before: x, after: y });
			}
		}
		if (count) behaviour.changed.push({ series: name, count, examples });
	}
}

// --- The smallest version bump the facts allow. ----------------------------------------------

const preOne = previous ? previous.version.startsWith("0.") : false;
const breaking = api.removed.length > 0 || api.changed.length > 0;
const minimumBump: Bump = !previous
	? "initial"
	: breaking
		? preOne
			? "minor"
			: "major"
		: api.added.length > 0 && !preOne
			? "minor"
			: "patch";

// Every identifier either build declares: the names release notes may put in code spans.
const identifiers = new Set<string>([pkg.name]);
for (const file of [
	builtTypes,
	previousDir && join(previousDir, "dist/index.d.ts"),
])
	if (file)
		for (const word of readFileSync(file, "utf8").match(/[A-Za-z_$][\w$]*/g) ??
			[])
			identifiers.add(word);

const facts: Facts = {
	package: pkg.name,
	previous,
	commits,
	files,
	api,
	behaviour,
	minimumBump,
	allowedIdentifiers: [...identifiers].sort(),
};

const json = `${JSON.stringify(facts, null, "\t")}\n`;
const out = flag("out");
if (out) writeFileSync(out, json);
else process.stdout.write(json);
