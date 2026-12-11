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
import { parseVersion, compareVersions } from "./versions.ts";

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

const next = parseVersion(version);
if (!next)
	problems.push(
		`"${version}" isn't a semver version like 1.2.3 or 1.3.0-beta.1.`,
	);
else if (facts.previous) {
	const prev = parseVersion(facts.previous.version);
	if (!prev)
		throw new Error(`Invalid previous version ${facts.previous.version}`);
	if (compareVersions(next, prev) <= 0)
		problems.push(
			`${version} isn't above the previous release ${facts.previous.version}.`,
		);
	else {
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

if (facts.behaviour.changed.length > 0) {
	let depth = 0;
	const explained = notes.split(/\r?\n/).some((line) => {
		const heading = /^(#{1,6})[ \t]+(.+)/.exec(line);
		if (!heading) return depth > 0 && line.trim() !== "";
		const level = heading[1]?.length ?? 0;
		if (/^Behaviou?r changes$/i.test(heading[2]?.trim() ?? "")) depth = level;
		else if (level <= depth) depth = 0;
		return false;
	});
	if (!explained)
		problems.push(
			`Occurrences differ in ${facts.behaviour.changed.length} corpus series. Explain the differences in a "Behaviour changes" section.`,
		);
}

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
