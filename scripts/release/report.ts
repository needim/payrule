import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readApi } from "./api.ts";
import {
	cases,
	compareLines,
	corpusLines,
	type CorpusCase,
	type CorpusBuild,
	type CorpusDiff,
} from "./corpus.ts";

type Bump = "initial" | "patch" | "minor" | "major";

export interface ReleaseFacts {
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
		changed: (CorpusDiff & { series: string })[];
	};
	minimumBump: Bump;
	allowedIdentifiers: string[];
	allowedLiterals: string[];
	allowedMembers: string[];
}

function apiChanges(
	after: ReadonlyMap<string, string>,
	before: ReadonlyMap<string, string> | undefined,
): ReleaseFacts["api"] {
	const api: ReleaseFacts["api"] = { added: [], removed: [], changed: [] };
	if (!before) return api;
	for (const [name, declaration] of after)
		if (!before.has(name)) api.added.push({ name, declaration });
	for (const [name, declaration] of before) {
		const now = after.get(name);
		if (now === undefined) api.removed.push({ name, declaration });
		else if (now !== declaration)
			api.changed.push({ name, before: declaration, after: now });
	}
	return api;
}

function compareCorpus(
	now: CorpusBuild,
	old: CorpusBuild | null,
): ReleaseFacts["behaviour"] {
	function occurrences(build: CorpusBuild, entry: CorpusCase) {
		try {
			// Use identical ISO endpoints for both builds, even if the adapter changed.
			return corpusLines(
				{
					createEngine: build.createEngine,
					isoDateAdapter: now.isoDateAdapter,
				},
				entry,
			);
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}
	const behaviour: ReleaseFacts["behaviour"] = {
		checked: old !== null,
		series: cases.length,
		changed: [],
		errors: [],
	};
	if (!old) behaviour.reason = "First release: nothing to compare with.";
	for (const entry of cases) {
		const { name } = entry;
		const b = occurrences(now, entry);
		if (typeof b === "string") behaviour.errors.push(`${name}: ${b}`);
		if (!old) continue;
		const a = occurrences(old, entry);
		if (typeof a === "string" || typeof b === "string") {
			if (a !== b)
				behaviour.changed.push({
					series: name,
					count: 1,
					examples: [
						{
							originalDate: "",
							before:
								typeof a === "string"
									? `throws: ${a}`
									: `${a.size} occurrences`,
							after:
								typeof b === "string"
									? `throws: ${b}`
									: `${b.size} occurrences`,
						},
					],
				});
		} else {
			const difference = compareLines(a, b);
			if (difference.count)
				behaviour.changed.push({ series: name, ...difference });
		}
	}
	return behaviour;
}

type Build = { types: string; code: string };
export function buildAt(folder: string): Build {
	return {
		types: join(folder, "dist/index.d.ts"),
		code: join(folder, "dist/index.js"),
	};
}

export async function releaseReport(
	history: Pick<ReleaseFacts, "package" | "previous" | "files" | "commits">,
	current: Build,
	former: Build | null,
): Promise<ReleaseFacts> {
	const before = former && readApi(former.types);
	const after = readApi(current.types, before?.declarations);
	const api = apiChanges(after.declarations, before?.declarations);
	const identifiers = new Set([
		history.package,
		...after.allowedIdentifiers,
		...(before?.allowedIdentifiers ?? []),
	]);
	const literals = new Set([
		...after.allowedLiterals,
		...(before?.allowedLiterals ?? []),
	]);
	const members = new Set([
		...after.allowedMembers,
		...(before?.allowedMembers ?? []),
	]);
	const load = async (file: string) =>
		(await import(pathToFileURL(file).href)) as CorpusBuild;
	const behaviour = compareCorpus(
		await load(current.code),
		former ? await load(former.code) : null,
	);
	const { previous } = history;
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

	return {
		...history,
		api,
		behaviour,
		minimumBump,
		allowedIdentifiers: [...identifiers].sort(),
		allowedLiterals: [...literals].sort(),
		allowedMembers: [...members].sort(),
	};
}
