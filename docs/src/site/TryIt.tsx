// A live example the reader can change: switches for a few parts of a series, the series as
// code with those parts framed, and the dates under it, computed by the engine as they switch.
// `<TryIt series={…} controls={[…]} />` in MDX.
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { createEngine, type Engine, type Series } from "../../../src";
import type { Patch } from "../model";
import { Choice, Segmented } from "../ui";
import { Example } from "./Example";
import { Tok } from "./Output";

type PlaySeries = Series<string, Patch>;

/** A choice: a plain value, its own label, or a labelled value of any shape. */
type Option = string | number | { label: string; value: unknown };

export interface TryControl {
	/**
	 * Where the part is in the series: `["rule", "skip"]`, `["exceptions", 0]`. A value of
	 * `undefined` takes it out (an exception left out of the list). Also framed in the code.
	 */
	path: (string | number)[];
	options: Option[];
	/**
	 * Instead of setting `path`, makes the series from the choice: for an edit that takes the
	 * engine, `(series, day, engine) => engine.rescheduleFrom(series, "2026-04-15", …)`.
	 */
	apply?: (
		series: PlaySeries,
		value: never,
		engine: Engine<string>,
	) => PlaySeries;
	/** The switch's name; the last part of `path` when left out. */
	label?: string;
	/** A line beside the switch per choice (by its label), saying what it does. */
	notes?: Record<string, string>;
	/** A dropdown instead of a segmented control, for long lists. */
	menu?: boolean;
}

type Plain = Record<string, unknown>;
type Key = string | number;

const isPlain = (v: unknown): v is Plain =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const labelOf = (o: Option) => (typeof o === "object" ? o.label : String(o));
const valueOf = (o: Option): unknown => (typeof o === "object" ? o.value : o);

/** A copy of `at` with the value at `path` replaced, through objects and lists. */
function setAt(at: unknown, path: Key[], value: unknown): unknown {
	const [head, ...rest] = path;
	if (head === undefined) return value;
	if (Array.isArray(at) || typeof head === "number") {
		const list = Array.isArray(at) ? [...at] : [];
		list[Number(head)] = setAt(list[Number(head)], rest, value);
		return list;
	}
	const object = isPlain(at) ? at : {};
	return { ...object, [head]: setAt(object[head], rest, value) };
}

function getAt(at: unknown, path: Key[]): unknown {
	for (const key of path)
		at = Array.isArray(at)
			? at[Number(key)]
			: isPlain(at)
				? at[key]
				: undefined;
	return at;
}

/** Without what a choice took out: `undefined` fields and list items, and lists left empty. */
function compact(value: unknown): unknown {
	if (Array.isArray(value))
		return value.filter((v) => v !== undefined).map(compact);
	if (!isPlain(value)) return value;
	const out: Plain = {};
	for (const [key, inner] of Object.entries(value)) {
		const kept = compact(inner);
		if (kept === undefined || (Array.isArray(kept) && kept.length === 0))
			continue;
		out[key] = kept;
	}
	return out;
}

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

const p = (text: string) => <Tok kind="punctuation">{text}</Tok>;

/** A value on one line; a part a switch sets is framed. */
function literal(value: unknown, path: Key[], marked: Key[][]): ReactNode {
	const shown = (() => {
		if (typeof value === "string")
			return <Tok kind="string">{JSON.stringify(value)}</Tok>;
		if (
			typeof value === "number" ||
			typeof value === "boolean" ||
			value === null
		)
			return <Tok kind="constant">{String(value)}</Tok>;
		if (Array.isArray(value))
			return (
				<>
					{p("[")}
					{value.map((item, i) => (
						<Fragment key={i}>
							{i > 0 && p(", ")}
							{literal(item, [...path, i], marked)}
						</Fragment>
					))}
					{p("]")}
				</>
			);
		if (isPlain(value))
			return (
				<>
					{p("{ ")}
					{Object.entries(value).map(([key, item], i) => (
						<Fragment key={key}>
							{i > 0 && p(", ")}
							{key}
							{p(": ")}
							{literal(item, [...path, key], marked)}
						</Fragment>
					))}
					{p(" }")}
				</>
			);
		return null;
	})();
	return marked.some((m) => same(m.map(String), path.map(String))) ? (
		<span className="try-key">{shown}</span>
	) : (
		shown
	);
}

export function TryIt({
	series,
	controls,
	...example
}: {
	series: PlaySeries;
	controls: TryControl[];
	count?: number;
	holidays?: boolean;
	weekendDays?: number[];
	amount?: number;
}) {
	// Each switch starts on the option the series already has, or on its first.
	const [picked, setPicked] = useState<number[]>(() =>
		controls.map((c) =>
			Math.max(
				0,
				c.apply
					? 0
					: c.options.findIndex((o) => same(valueOf(o), getAt(series, c.path))),
			),
		),
	);
	const current = useMemo(() => {
		const engine = createEngine();
		let at: unknown = series;
		controls.forEach((c, i) => {
			const option = c.options[picked[i] ?? 0];
			if (option === undefined) return;
			at = c.apply
				? c.apply(compact(at) as PlaySeries, valueOf(option) as never, engine)
				: setAt(at, c.path, valueOf(option));
		});
		return compact(at) as PlaySeries;
	}, [series, controls, picked]);
	// A part taken out leaves nothing to frame; a list item framed by index stays on its item.
	const marked = controls.map((c) => c.path);
	return (
		<div className="try">
			<div className="try-bar">
				{controls.map((c, i) => {
					const options = c.options.map((o, j) => ({
						value: String(j),
						label: labelOf(o),
					}));
					const index = picked[i] ?? 0;
					const label = labelOf(c.options[index] ?? "");
					const name = c.label ?? String(c.path.at(-1) ?? "");
					const set = (next: string) =>
						setPicked((all) => all.map((v, j) => (j === i ? Number(next) : v)));
					return (
						<div key={`${name}-${i}`} className="try-control">
							<span className="try-label">{name}</span>
							{c.menu ? (
								<Choice
									label={name}
									value={String(index)}
									options={options}
									onChange={set}
								/>
							) : (
								<Segmented
									label={name}
									value={String(index)}
									options={options}
									onChange={set}
								/>
							)}
							{c.notes?.[label] && (
								<span className="try-note">{c.notes[label]}</span>
							)}
						</div>
					);
				})}
			</div>
			<div className="code">
				<pre>
					<code>
						<span className="line">{p("{")}</span>
						{Object.entries(current).map(([key, value]) => (
							<span
								key={key}
								className="line"
								style={{ "--indent": "2ch" } as never}
							>
								{"  "}
								{key}
								{p(": ")}
								{literal(value, [key], marked)}
								{p(",")}
							</span>
						))}
						<span className="line">{p("}")}</span>
					</code>
				</pre>
			</div>
			<Example key={JSON.stringify(picked)} series={current} {...example} />
		</div>
	);
}
