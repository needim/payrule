#!/usr/bin/env node
/**
 * Checks a proposed release against the facts before anything is published: the version and
 * the notes the `/release` skill (or a person) wrote. It fails on a version below what the API
 * diff requires, a breaking change the notes leave out, behaviour changes without a section for
 * them, and any code-formatted name that neither build declares, the usual sign of a made-up API.
 *
 *   node scripts/release/check.ts --facts facts.json --version 0.2.0 --notes notes.md
 */
import { readFileSync } from "node:fs";

const arg = (name: string): string => {
	const i = process.argv.indexOf(`--${name}`);
	const value = i > 0 ? process.argv[i + 1] : undefined;
	if (!value) throw new Error(`Missing --${name}`);
	return value;
};

interface Facts {
	package: string;
	previous: { version: string } | null;
	api: {
		removed: { name: string }[];
		changed: { name: string }[];
	};
	behaviour: { changed: { series: string }[]; errors: string[] };
	minimumBump: "initial" | "patch" | "minor" | "major";
	allowedIdentifiers: string[];
}

const facts = JSON.parse(readFileSync(arg("facts"), "utf8")) as Facts;
const version = arg("version").replace(/^v/, "");
const notes = readFileSync(arg("notes"), "utf8");
const problems: string[] = [];

// --- The version. -----------------------------------------------------------------------------

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const parse = (v: string) => {
	const m = SEMVER.exec(v);
	return m
		? {
				core: [Number(m[1]), Number(m[2]), Number(m[3])] as const,
				pre: m[4] ?? null,
			}
		: null;
};
/** Negative when a < b, by semver precedence. */
function compare(a: string, b: string): number {
	const x = parse(a);
	const y = parse(b);
	if (!x || !y) return Number.NaN;
	for (let i = 0; i < 3; i++)
		if (x.core[i] !== y.core[i]) return (x.core[i] ?? 0) - (y.core[i] ?? 0);
	if (x.pre === y.pre) return 0;
	if (x.pre === null) return 1;
	if (y.pre === null) return -1;
	return comparePre(x.pre, y.pre);
}

/**
 * Pre-release identifiers by semver's rules: dot by dot, numbers as numbers (beta.9 before
 * beta.10), a number before a word, and a shorter list before a longer one it starts.
 */
function comparePre(a: string, b: string): number {
	const x = a.split(".");
	const y = b.split(".");
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const [p, q] = [x[i] as string, y[i] as string];
		if (p === q) continue;
		const [np, nq] = [/^\d+$/.test(p), /^\d+$/.test(q)];
		if (np && nq) return Number(p) - Number(q);
		if (np !== nq) return np ? -1 : 1;
		return p < q ? -1 : 1;
	}
	return x.length - y.length;
}

const next = parse(version);
if (!next)
	problems.push(
		`"${version}" isn't a semver version like 1.2.3 or 1.3.0-beta.1.`,
	);
else if (facts.previous) {
	const prev = parse(facts.previous.version);
	if (compare(version, facts.previous.version) <= 0)
		problems.push(
			`${version} isn't above the previous release ${facts.previous.version}.`,
		);
	else if (prev) {
		const bump =
			next.core[0] > prev.core[0]
				? "major"
				: next.core[1] > prev.core[1]
					? "minor"
					: "patch";
		const rank = { initial: 0, patch: 1, minor: 2, major: 3 } as const;
		if (rank[bump] < rank[facts.minimumBump])
			problems.push(
				`${version} is a ${bump} release, but the API diff needs at least ${facts.minimumBump}.`,
			);
	}
}

// --- The build and the corpus. ----------------------------------------------------------------

for (const error of facts.behaviour.errors)
	problems.push(`The build throws on a corpus series, ${error}`);

// --- The notes. -------------------------------------------------------------------------------

if (!notes.trim()) problems.push("The notes are empty.");

for (const { name } of [...facts.api.removed, ...facts.api.changed])
	if (!notes.includes(name))
		problems.push(
			`\`${name}\` was removed or changed, and the notes don't mention it.`,
		);

if (
	facts.behaviour.changed.length > 0 &&
	!/^#+\s*Behaviou?r changes/im.test(notes)
)
	problems.push(
		`Occurrences differ in ${facts.behaviour.changed.length} corpus series; the notes need a "Behaviour changes" section.`,
	);

// Code spans that look like names (`between`, `series.next()`, `PaymentPolicy`) must be names
// one of the two builds declares.
const allowed = new Set(facts.allowedIdentifiers);
const NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/;
for (const [, span = ""] of notes.matchAll(/`([^`\n]+)`/g)) {
	if (!NAME.test(span)) continue;
	const unknown = span
		.replace(/\(\)$/, "")
		.split(".")
		.filter((part) => !allowed.has(part));
	if (unknown.length > 0)
		problems.push(
			`\`${span}\` names ${unknown.join(", ")}, which neither build declares.`,
		);
}

if (problems.length > 0) {
	console.error(
		`Release ${version} doesn't check out:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
	);
	process.exit(1);
}
console.log(
	`Release ${facts.package}@${version} checks out` +
		(facts.previous
			? ` (from ${facts.previous.version}, at least ${facts.minimumBump}).`
			: " (first release)."),
);
