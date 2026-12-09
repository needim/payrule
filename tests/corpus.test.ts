import { describe, expect, it } from "vite-plus/test";
import corpus from "../scripts/release/corpus.json" with { type: "json" };
import { createEngine, type Series } from "../src";

// The release corpus (scripts/release/corpus.json) as snapshots: every occurrence of every
// series for three years. A change that moves any date, due date or patch shows up here, in the
// pull request, line by line. When it's meant, update with `vp test run -u` and say so in the
// release notes' "Behaviour changes"; scripts/release/facts.ts finds the same difference against
// the published version.

const engine = createEngine({ calendars: { default: corpus.calendar } });

describe("corpus", () => {
	it.each(corpus.series.map((s) => [s.name, s.series] as const))(
		"%s",
		(_, series) => {
			const typed = series as Series<string, Record<string, unknown>>;
			const to = `${Number(typed.start.slice(0, 4)) + 3}-12-31`;
			const lines = engine
				.compile(typed)
				.between(typed.start, to)
				.map(
					(o) =>
						`${o.originalDate} → ${o.date} due ${o.dueDate}` +
						(o.moved ? " moved" : "") +
						(o.patch ? ` ${JSON.stringify(o.patch)}` : ""),
				);
			expect(lines.join("\n")).toMatchSnapshot();
		},
	);
});
