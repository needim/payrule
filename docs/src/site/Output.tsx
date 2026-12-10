// What a code block returns, computed by the real engine and folded under the block: a row
// that opens to the values, written as JavaScript and coloured as Shiki colours code
// (site.css's --shiki-* tokens). Nothing here is typed by hand, so it can't drift from PayRule.
import { ChevronRight } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import {
	type CompiledSeries,
	createEngine,
	type Engine,
	type Occurrence,
	type Series,
} from "../../../src";
import type { Patch } from "../model";

type Kind =
	| "punctuation"
	| "key"
	| "constant"
	| "string"
	| "comment"
	| "function";

/** One coloured piece of code. */
export function Tok({ kind, children }: { kind: Kind; children: ReactNode }) {
	return <span className={`tok-${kind}`}>{children}</span>;
}

type Piece = [Kind, string];

const WIDTH = 72;
const INDENT = "  ";

const isPlain = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** The pieces of a value on one line. */
function inline(value: unknown): Piece[] {
	if (typeof value === "string") return [["string", JSON.stringify(value)]];
	if (
		value === null ||
		value === undefined ||
		typeof value === "number" ||
		typeof value === "boolean"
	)
		return [["constant", String(value)]];
	if (Array.isArray(value)) {
		if (value.length === 0) return [["punctuation", "[]"]];
		return [
			["punctuation", "["],
			...value.flatMap((item, i): Piece[] => [
				...(i > 0 ? ([["punctuation", ", "]] as Piece[]) : []),
				...inline(item),
			]),
			["punctuation", "]"],
		];
	}
	if (isPlain(value)) {
		const entries = Object.entries(value);
		if (entries.length === 0) return [["punctuation", "{}"]];
		return [
			["punctuation", "{ "],
			...entries.flatMap(([key, item], i): Piece[] => [
				...(i > 0 ? ([["punctuation", ", "]] as Piece[]) : []),
				["key", key],
				["punctuation", ": "],
				...inline(item),
			]),
			["punctuation", " }"],
		];
	}
	return [["constant", typeof value]];
}

const width = (pieces: Piece[]) =>
	pieces.reduce((sum, [, text]) => sum + text.length, 0);

/**
 * A value as lines of pieces: on one line when it fits, otherwise one entry per line, each laid
 * out the same way. `limit` cuts a long list to its first items and says how many are left.
 */
function lines(
	value: unknown,
	depth: number,
	lead: Piece[],
	tail: string,
	limit?: number,
): Piece[][] {
	const pad: Piece[] = depth ? [["punctuation", INDENT.repeat(depth)]] : [];
	const flat = inline(value);
	const cut =
		Array.isArray(value) && limit !== undefined && value.length > limit;
	if (
		!cut &&
		(INDENT.length * depth + width(lead) + width(flat) + tail.length <= WIDTH ||
			!(Array.isArray(value) || isPlain(value)))
	)
		return [
			[
				...pad,
				...lead,
				...flat,
				...(tail ? [["punctuation", tail] as Piece] : []),
			],
		];
	const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
	const items: [Piece[], unknown][] = Array.isArray(value)
		? value.slice(0, cut ? limit : undefined).map((item) => [[], item])
		: Object.entries(value as Record<string, unknown>).map(([key, item]) => [
				[
					["key", key],
					["punctuation", ": "],
				],
				item,
			]);
	const rest = cut ? (value as unknown[]).length - (limit ?? 0) : 0;
	return [
		[...pad, ...lead, ["punctuation", open]],
		...items.flatMap(([itemLead, item], i) =>
			lines(item, depth + 1, itemLead, i < items.length - 1 || rest ? "," : ""),
		),
		...(rest
			? [
					[
						["punctuation", INDENT.repeat(depth + 1)],
						["comment", `// … ${rest} more`],
					] as Piece[],
				]
			: []),
		[...pad, ["punctuation", close + tail]],
	];
}

/**
 * A call as the block above writes it, in its colours: `between("2026-01-01", { by: "dueDate" })`.
 * Enough of TypeScript for the calls these outputs label: names, strings, numbers, keys.
 */
function callPieces(call: string): Piece[] {
	const pieces: Piece[] = [];
	const token =
		/("(?:[^"\\]|\\.)*")|(\b\d[\d_]*\b|\btrue\b|\bfalse\b|\bnull\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)(?=\s*:)|([^"\w$]+|[\w$]+)/g;
	for (const [, string, constant, name, key, rest] of call.matchAll(token)) {
		if (string) pieces.push(["string", string]);
		else if (constant) pieces.push(["constant", constant]);
		else if (name) pieces.push(["function", name]);
		else if (key) pieces.push(["key", key]);
		else if (rest)
			pieces.push([/^[\w$]/.test(rest) ? "key" : "punctuation", rest]);
	}
	return pieces;
}

/** How the folded row describes a value, so it says something before it opens. */
function summary(value: unknown): string {
	if (Array.isArray(value))
		return `${value.length} ${value.length === 1 ? "item" : "items"}`;
	if (value === null) return "null";
	if (isPlain(value)) return "object";
	return typeof value;
}

/** A call: the compiled series, the engine, and the series as written (for `engine.diff`). */
type Run = (
	series: CompiledSeries<string, Patch>,
	engine: Engine<string>,
	written: Series<string, Patch>,
) => unknown;

export function Output({
	series,
	calls,
	weekendDays = [6, 7],
	holidays = [],
	limit,
}: {
	/** The series the block works on, compiled with the calendar below. */
	series: Series<string, Patch>;
	/** Each call the block makes, as the text the block shows and the call itself. */
	calls: [label: string, run: Run][];
	weekendDays?: number[];
	holidays?: string[];
	/** Lists longer than this show their first items only. */
	limit?: number;
}) {
	const results = useMemo(() => {
		const engine = createEngine({
			calendars: { default: { weekendDays, holidays } },
		});
		const compiled = engine.compile(series);
		return calls.map(([label, run]) => {
			const value = run(compiled, engine, series);
			return { label, value, lines: lines(value, 0, [], "", limit) };
		});
	}, [series, calls, weekendDays, holidays, limit]);
	const columns = columnsOf(results.map((r) => r.value));
	const hint =
		results.length === 1 && results[0]
			? summary(results[0].value)
			: `${results.length} calls`;
	return (
		<details className="code-output" data-pagefind-ignore>
			<summary>
				<ChevronRight
					size={14}
					aria-hidden="true"
					className="code-output-chevron"
				/>
				Output
				<span className="code-output-hint">{hint}</span>
			</summary>
			{results.map(({ label, value, lines }) => (
				<section key={label} className="code-output-result">
					{results.length > 1 && (
						<div className="code-output-label">
							<Tok kind="comment">{"// "}</Tok>
							<Pieces pieces={callPieces(label)} />
						</div>
					)}
					{isOccurrences(value) ? (
						<OccurrenceTable
							occurrences={value}
							limit={limit}
							columns={columns}
						/>
					) : (
						<pre>
							<code>
								{lines.map((pieces, l) => (
									<span className="line" key={l}>
										<Pieces pieces={pieces} />
									</span>
								))}
							</code>
						</pre>
					)}
				</section>
			))}
		</details>
	);
}

function Pieces({ pieces }: { pieces: Piece[] }) {
	return pieces.map(([kind, text], p) => (
		<Tok key={p} kind={kind}>
			{text}
		</Tok>
	));
}

type Shown = Occurrence<string, Patch> & { key?: unknown };

const isOccurrence = (v: unknown): v is Shown =>
	isPlain(v) && "originalDate" in v && "dueDate" in v && "cancelled" in v;

/** An occurrence, a list of them, or `null` where one was asked for: shown as a table. */
const isOccurrences = (v: unknown): v is Shown[] | Shown =>
	isOccurrence(v) ||
	(Array.isArray(v) && v.length > 0 && v.every(isOccurrence));

/**
 * Occurrences as rows: a column per date, the patch, and what an exception did. The key column
 * shows only for `engine.between`, the status column only when something was moved or
 * cancelled.
 */
/** Which optional columns the tables of one output show, so they all line up. */
interface Columns {
	keyed: boolean;
	status: boolean;
}

const asList = (v: Shown[] | Shown) => (Array.isArray(v) ? v : [v]);

function columnsOf(values: unknown[]): Columns {
	const all = values.filter(isOccurrences).flatMap(asList);
	return {
		keyed: all.some((o) => o.key !== undefined),
		status: all.some((o) => o.moved || o.cancelled),
	};
}

function OccurrenceTable({
	occurrences,
	limit,
	columns: { keyed, status },
}: {
	occurrences: Shown[] | Shown;
	limit: number | undefined;
	columns: Columns;
}) {
	const all = asList(occurrences);
	const shown = limit === undefined ? all : all.slice(0, limit);
	const rest = all.length - shown.length;
	return (
		<div className="code-output-table">
			<table className="example-table">
				<colgroup>
					{keyed && <col className="code-output-col-key" />}
					<col className="code-output-col-date" />
					<col className="code-output-col-date" />
					<col className="code-output-col-date" />
					<col />
					{status && <col className="code-output-col-status" />}
				</colgroup>
				<thead>
					<tr>
						{keyed && <th>key</th>}
						<th>originalDate</th>
						<th>date</th>
						<th>dueDate</th>
						<th>patch</th>
						{status && <th>status</th>}
					</tr>
				</thead>
				<tbody>
					{shown.map((o) => (
						<tr key={`${String(o.key)}-${o.originalDate}`}>
							{keyed && <td>{typeof o.key === "string" ? o.key : ""}</td>}
							<td>{o.originalDate}</td>
							<td>{o.date}</td>
							<td>{o.dueDate}</td>
							<td>
								{o.patch === undefined ? (
									<span className="code-output-none">–</span>
								) : (
									<Pieces pieces={inline(o.patch)} />
								)}
							</td>
							{status && (
								<td>
									{o.cancelled ? (
										<span className="code-output-status" data-mark="cancelled">
											cancelled
										</span>
									) : o.moved ? (
										<span className="code-output-status" data-mark="moved">
											moved
										</span>
									) : (
										""
									)}
								</td>
							)}
						</tr>
					))}
				</tbody>
			</table>
			{rest > 0 && <div className="code-output-more">… {rest} more</div>}
		</div>
	);
}
