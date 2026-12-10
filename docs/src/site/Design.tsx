// Pictures for the Design and trade-offs page (the look is in styles.css's top comment): the
// same year stored two ways, and the measured timings as bars. Colours follow src/marks.ts.
import { CalendarDays, Clock, Package } from "lucide-react";
import type { ReactNode } from "react";

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/**
 * One salary for a year, stored as rows (twelve, a raise from April rewriting nine of them, month
 * thirteen not there yet) and as PayRule stores it (one rule running on past the year, a bonus,
 * a raise from April and a moved payment as three small edits).
 */
export function RowsVsRule() {
	return (
		<figure className="rvr" data-pagefind-ignore>
			<div className="rvr-side">
				<p className="rvr-label">
					<span className="rvr-cross" aria-hidden="true">
						×
					</span>
					rows ahead
				</p>
				<ol className="rvr-track">
					{MONTHS.map((m, i) => (
						<li
							key={m}
							className={i >= 3 ? "rvr-row is-rewritten" : "rvr-row"}
							title={i >= 3 ? `${m}: rewritten by the raise` : m}
						>
							<span className="rvr-month">{m}</span>
						</li>
					))}
					<li
						className="rvr-row is-missing"
						title="Month thirteen: not generated yet"
					>
						?
					</li>
				</ol>
				<p className="rvr-note">
					12 rows stored and growing; a raise from April rewrites 9 of them, and
					month 13 doesn't exist yet.
				</p>
			</div>
			<div className="rvr-side">
				<p className="rvr-label">
					<span className="rvr-tick" aria-hidden="true">
						✓
					</span>
					PayRule
				</p>
				<div className="rvr-track rvr-rule">
					<span className="rvr-line" aria-hidden="true" />
					<span
						className="rvr-segment"
						data-mark="edited"
						style={{ gridColumn: "4 / 14" }}
					>
						<span>from Apr: raise</span>
					</span>
					<span
						className="rvr-pin"
						data-mark="edited"
						style={{ gridColumn: "2" }}
					>
						bonus
					</span>
					<span
						className="rvr-pin"
						data-mark="moved"
						style={{ gridColumn: "6" }}
					>
						moved
					</span>
					<span className="rvr-more" aria-hidden="true">
						→ ∞
					</span>
				</div>
				<p className="rvr-note">
					1 rule and 3 edits stored, whatever the range; any month, next year's
					included, computed when it's asked for.
				</p>
			</div>
		</figure>
	);
}

/** A measured operation: what, how long in microseconds, and the time as written. */
interface Timing {
	label: string;
	us: number;
}

const TIMINGS: Timing[] = [
	{ label: "Compile a simple series", us: 0.4 },
	{ label: "One month of a monthly series started in 1990", us: 1.9 },
	{ label: "The same month in the year 2500", us: 2 },
	{ label: "next() from a date", us: 3.5 },
	{ label: "One month of a daily series started in 1990", us: 4.3 },
	{ label: "Compile a series with 432 exceptions and 35 changes", us: 120 },
	{ label: "One month of that series", us: 2 },
	{ label: "One month of 10,000 compiled series, merged", us: 8_000 },
	{ label: "The same, compiling all 10,000 in the call", us: 19_000 },
	{ label: "A whole year of 10,000 series (120,000 occurrences)", us: 47_000 },
];

const written = (us: number) => (us >= 1000 ? `~${us / 1000} ms` : `~${us} µs`);

/** The timings as bars on a log scale, so microseconds and milliseconds share one axis. */
export function Timings() {
	const top = Math.log10(Math.max(...TIMINGS.map((t) => t.us)));
	return (
		<figure className="timings" data-pagefind-ignore>
			<ol>
				{TIMINGS.map((t) => (
					<li key={t.label}>
						<span className="timings-label">{t.label}</span>
						<span className="timings-bar" aria-hidden="true">
							<span
								style={{
									width: `${Math.max(4, ((Math.log10(t.us) + 1) / (top + 1)) * 100)}%`,
								}}
								className={t.us >= 1000 ? "is-many" : undefined}
							/>
						</span>
						<span className="timings-time">{written(t.us)}</span>
					</li>
				))}
			</ol>
			<figcaption>
				Median of repeated runs, Node 26 on an Apple-silicon laptop, December
				2026: a rough order of magnitude, on a log scale. Grey bars are one
				series, light ones 10,000. Run it yourself with <code>pnpm bench</code>.
			</figcaption>
		</figure>
	);
}

/**
 * What has to be the same on every device for them to agree on dates, and what doesn't: the
 * holiday calendar and the PayRule version must match; the clock may differ.
 */
export function SyncChecklist() {
	const items: {
		icon: typeof CalendarDays;
		title: string;
		body: ReactNode;
		match: boolean;
	}[] = [
		{
			icon: CalendarDays,
			title: "The holiday calendar",
			body: (
				<>
					It's an input to every due date. <strong>Sync it as data</strong>, not
					baked into each app build, or two devices{" "}
					<strong>roll the same payment to different days</strong>.
				</>
			),
			match: true,
		},
		{
			icon: Package,
			title: "The PayRule version",
			body: (
				<>
					Or versions whose release check <strong>found no moved dates</strong>:
					every release is compared, occurrence by occurrence, against a corpus
					of real schedules.
				</>
			),
			match: true,
		},
		{
			icon: Clock,
			title: "The clock",
			body: (
				<>
					“Today” <strong>never comes from PayRule</strong>. A device with a
					wrong clock shows the same dates; only your app's idea of{" "}
					<strong>overdue</strong> differs.
				</>
			),
			match: false,
		},
	];
	return (
		<ul className="sync-checklist" data-pagefind-ignore>
			{items.map(({ icon: Icon, title, body, match }) => (
				<li key={title} data-mark={match ? "moved" : "paid"}>
					<span className="sync-icon" aria-hidden="true">
						<Icon size={16} />
					</span>
					<div>
						<p className="sync-title">
							{title}
							<span className="sync-status">
								{match ? "must match" : "can differ"}
							</span>
						</p>
						<p className="sync-body">{body}</p>
					</div>
				</li>
			))}
		</ul>
	);
}

/**
 * An edit left without its date. A monthly payment on the 15th, March marked paid and June set
 * to 1,250 ahead of time; then the schedule moves to the 26th from April on. March is before the
 * change and keeps its edit; 15 June is no longer a date the rule gives, so June's edit has
 * nothing to apply to. Checked against the engine: isOriginal("2026-06-15") is false.
 */
export function OrphanedEdit() {
	const months = ["Mar", "Apr", "May", "Jun"];
	return (
		<figure className="orphan" data-pagefind-ignore>
			<div className="orphan-grid">
				<span className="orphan-label">before · the 15th</span>
				{months.map((m) => (
					<span key={m} className="orphan-cell">
						15 {m}
						{m === "Mar" && (
							<span className="orphan-chip" data-mark="edited">
								paid
							</span>
						)}
						{m === "Jun" && (
							<span className="orphan-chip" data-mark="edited">
								1,250
							</span>
						)}
					</span>
				))}
				<span className="orphan-label" data-mark="schedule">
					from Apr · the 26th
				</span>
				{months.map((m) =>
					m === "Mar" ? (
						<span key={m} className="orphan-cell is-kept">
							15 Mar
							<span className="orphan-chip" data-mark="edited">
								paid
							</span>
						</span>
					) : (
						<span key={m} className="orphan-cell is-after">
							26 {m}
							{m === "Jun" && <span className="orphan-unpaid">1,000</span>}
						</span>
					),
				)}
				<span className="orphan-label" aria-hidden="true" />
				<span className="orphan-left" data-mark="edited">
					<span className="orphan-note">
						<span className="orphan-ok" aria-hidden="true">
							✓
						</span>
						March is before the change: its edit stays.
					</span>
					<span className="orphan-note">
						<span className="orphan-chip is-orphan">1,250 · 15 Jun</span>
						kept, but 15 June is no longer a date
					</span>
				</span>
			</div>
			<figcaption>
				<span>Your app decides:</span>
				<span className="orphan-choice">carry it to 26 Jun</span>
				<span className="orphan-choice">drop it</span>
				<span className="orphan-choice">ask the user</span>
			</figcaption>
		</figure>
	);
}
