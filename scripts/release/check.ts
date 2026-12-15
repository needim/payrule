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
import type { ReleaseFacts } from "./report.ts";
import { parseVersion, compareVersions } from "./versions.ts";

const arg = (name: string): string => {
	const i = process.argv.indexOf(`--${name}`);
	const value = i > 0 ? process.argv[i + 1] : undefined;
	if (!value) throw new Error(`Missing --${name}`);
	return value;
};

// Examples and draft comments don't explain a release. Keep inline code
// spans for the API checks, including a literal comment marker in a span.
function releaseProse(markdown: string) {
	const lines: string[] = [];
	let fence = "";
	let comment = false;
	for (let line of markdown.split(/\r\n?|\n/)) {
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		const run = marker?.[1] ?? "";
		const info = marker?.[2] ?? "";
		if (fence) {
			// A closing fence uses the same character at least as many times.
			if (run.startsWith(fence) && !info.trim()) fence = "";
			continue;
		}
		if (!comment && run && (run.startsWith("~") || !info.includes("`"))) {
			fence = run;
			continue;
		}
		if (comment) line = "<!--" + line;
		lines.push(
			line.replace(/(`+).*?\1|<!--(?:.*?-->|.*$)/g, (part) => {
				if (part.startsWith("`")) return part;
				comment = !part.endsWith("-->");
				return " ".repeat(part.length);
			}),
		);
	}
	return lines.join("\n");
}

const facts = JSON.parse(readFileSync(arg("facts"), "utf8")) as ReleaseFacts;
const version = arg("version").replace(/^v/, "");
const notes = releaseProse(readFileSync(arg("notes"), "utf8"));
const problems: string[] = [];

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

for (const error of facts.behaviour.errors)
	problems.push(`The build throws on a corpus series, ${error}`);

if (!notes.trim()) problems.push("The notes are empty.");

const mentioned = new Set(notes.match(/[\w$]+/g));
for (const { name } of [...facts.api.removed, ...facts.api.changed])
	if (!mentioned.has(name))
		problems.push(
			`\`${name}\` was removed or changed, and the notes don't mention it.`,
		);

if (facts.behaviour.changed.length > 0) {
	let depth = 0;
	const explained = notes.split("\n").some((line) => {
		const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
		if (!heading) return depth > 0 && /[\p{L}\p{N}]/u.test(line);
		const level = heading[1]?.length ?? 0;
		if (/^Behaviou?r changes(?:[ \t]+#+)?$/i.test(heading[2]?.trim() ?? ""))
			depth = level;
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
const literals = new Set(facts.allowedLiterals);
const members = new Set(facts.allowedMembers);
const calls = new Set(
	facts.allowedMembers
		.filter((name) => name.endsWith("()"))
		.map((name) => name.slice(name.lastIndexOf(".") + 1)),
);
// Release notes often use a variable name. In particular "series" can
// refer either to the stored definition or the result of compile().
function declaredMember(span: string) {
	const dot = span.indexOf(".");
	if (dot < 0) return !span.endsWith("()") || calls.has(span);
	const receiver = span.slice(0, dot);
	if (receiver === facts.package) return members.has(span.slice(dot + 1));
	const owners = [
		receiver,
		receiver.charAt(0).toUpperCase() + receiver.slice(1),
	];
	if (receiver === "series") owners.push("CompiledSeries");
	if (receiver === "payment") owners.push("PaymentPolicy");
	if (receiver === "adapter") owners.push("DateAdapter");
	return owners.some((name) => members.has(name + span.slice(dot)));
}
const NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/;
for (const [, span = ""] of notes.matchAll(/`([^`\n]+)`/g)) {
	if (!NAME.test(span) || literals.has(span)) continue;
	const unknown = span
		.replace(/\(\)$/, "")
		.split(".")
		.filter((part, index, parts) => {
			if (allowed.has(part)) return false;
			// A receiver may be written as an instance (engine.between) or a type (Engine.between).
			return (
				index !== 0 ||
				parts.length === 1 ||
				!allowed.has(part.charAt(0).toUpperCase() + part.slice(1))
			);
		});
	if (unknown.length > 0)
		problems.push(
			`\`${span}\` names ${unknown.join(", ")}, which neither build declares.`,
		);
	else if (!declaredMember(span))
		problems.push(`Neither build declares \`${span}\`.`);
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
