// TLC explores the finite model. Its actual states supply the expectations for
// the public TypeScript API after rescheduling, compaction and deferral.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createEngine, type Series } from "../src";

const root = resolve(import.meta.dirname, "..");
const version = "1.7.4";
const checksum =
	"936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
async function tools() {
	const cache = join(root, "node_modules/.cache/payrule");
	const jar = resolve(
		process.env.TLA2TOOLS_JAR ?? join(cache, `tla2tools-${version}.jar`),
	);
	const local = existsSync(jar) || !!process.env.TLA2TOOLS_JAR;
	let bytes: Uint8Array;
	if (local) bytes = readFileSync(jar);
	else {
		const response = await fetch(
			`https://github.com/tlaplus/tlaplus/releases/download/v${version}/tla2tools.jar`,
			{ signal: AbortSignal.timeout(60000) },
		);
		if (!response.ok)
			throw new Error(`Cannot download TLC (${response.status})`);
		bytes = new Uint8Array(await response.arrayBuffer());
	}
	assert.equal(
		createHash("sha256").update(bytes).digest("hex"),
		checksum,
		"Unexpected TLC jar",
	);
	if (!local) {
		mkdirSync(cache, { recursive: true });
		writeFileSync(jar, bytes);
	}
	return jar;
}

const engine = createEngine();
type Bill = { paid?: boolean; amount?: number };
const date = (month: number, day: number) =>
	`2028-0${month}-${String(day).padStart(2, "0")}`;
const key = (day: string) => Number(day.slice(5).replace("-", ""));

function checkScenario([base, month, day, grace, stored]: [
	number,
	number,
	number,
	number,
	number,
]) {
	const from = date(month, base);
	const start = date(1, base);
	const original: Series<string, Bill> = {
		start,
		rule: { freq: "monthly", count: 3 },
		changes: [
			...(stored
				? [{ from, rule: { freq: "monthly" as const, count: 4 - month } }]
				: []),
			{ from, patch: { amount: 125 } },
			{ from, patch: { amount: 200 } },
		],
		exceptions: [{ date: start, patch: { paid: true } }],
	};
	const moved = engine.rescheduleFrom(
		original,
		from,
		{ freq: "monthly", byMonthDay: [day] },
		{ payment: { grace } },
	);
	assert.equal(
		engine.compile(moved).nextOriginal(date(month, 1), { inclusive: true }),
		date(month, day),
	);
	const compact = engine.compact({
		...moved,
		changes: [{ from, patch: { amount: 125 } }, ...(moved.changes ?? [])],
	});
	const later = engine.deferOccurrence(compact, date(month, day), {
		carry: ["amount"],
		defaults: { amount: 100 },
	});
	return [original, moved, compact, later].map((series, phase) => ({
		phase,
		plans: (series.changes ?? [])
			.filter((c) => c.rule !== undefined)
			.map((c) => [
				key(c.from),
				c.rule?.byMonthDay?.[0] ?? key(c.start ?? c.from) % 100,
			]),
		rows: engine
			.compile(series)
			.between(start, "2028-12-31", { includeCancelled: true })
			.map((o) => [
				key(o.originalDate),
				key(o.dueDate),
				o.patch?.amount ?? 100,
				Number(!!o.patch?.paid),
				Number(o.cancelled),
			]),
	}));
}

function verify(dump: string) {
	const cases = new Map<string, ReturnType<typeof checkScenario>>();
	const seen = new Set<string>();
	for (const state of dump.split(/^State \d+:\s*/m).slice(1)) {
		const fields = new Map(
			state
				.trim()
				.split("/\\ ")
				.slice(1)
				.map((pair) => {
					const [name, value] = pair.split(" = ");
					if (!name || !value) throw new Error("Unexpected TLC state format");
					return [name, value.trim()] as const;
				}),
		);
		const field = (name: string) => {
			const raw = fields.get(name);
			assert.ok(raw, `Missing TLC field ${name}`);
			return JSON.parse(
				raw
					.replaceAll("<<", "[")
					.replaceAll(">>", "]")
					.replace("{", "[")
					.replace("}", "]"),
			) as unknown;
		};
		const input = field("scenario") as Parameters<typeof checkScenario>[0];
		const id = input.join(",");
		if (!cases.has(id)) cases.set(id, checkScenario(input));
		const phase = field("phase") as number;
		const actual = cases.get(id)?.[phase];
		const expected = {
			phase,
			plans: field("plans"),
			rows: field("rows"),
		};
		assert.deepEqual(
			actual,
			expected,
			`TLC disagreement for [${id}], phase ${phase}\n${JSON.stringify({ expected, actual })}`,
		);
		seen.add(id + "/" + phase);
	}
	assert.equal(cases.size, 72);
	assert.equal(seen.size, cases.size * 4);
	console.log(
		`TLC and PayRule agree on ${seen.size} states across ${cases.size} scenarios`,
	);
}

const jar = await tools();
const dir = mkdtempSync(join(tmpdir(), "payrule-tlc-"));
try {
	for (const file of ["Payments.cfg", "Payments.tla"])
		copyFileSync(join(root, "tests/formal", file), join(dir, file));
	execFileSync(
		"java",
		[
			"-XX:+UseParallelGC",
			"-Xmx384m",
			`-Djava.io.tmpdir=${dir}`,
			"-cp",
			jar,
			"tlc2.TLC",
			"-workers",
			"1",
			"-dump",
			"graph",
			"Payments",
		],
		{ cwd: dir, stdio: "inherit", timeout: 120000 },
	);
	verify(readFileSync(join(dir, "graph.dump"), "utf8"));
} finally {
	rmSync(dir, { force: true, recursive: true });
}
