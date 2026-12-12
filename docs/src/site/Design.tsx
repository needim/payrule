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

/** One salary for a year: 1,000 a month, a bonus in February, a raise to 1,100 from April. */
const AMOUNTS = MONTHS.map((_, i) => (i === 1 ? 1500 : i >= 3 ? 1100 : 1000));

/** An amount in a 13-column cell: 1.5k, 1.1k, 1k. */
const short = (amount: number) =>
	`${(amount / 1000).toFixed(1).replace(/\.0$/, "")}k`;

/** What touched a month: the bonus (Feb), the move (Jun), the raise (Apr on). */
const markOf = (i: number) =>
	i === 5 ? "moved" : i === 1 || i >= 3 ? "edited" : undefined;

/**
 * One salary for a year, stored two ways on one month axis, with the same three edits on both:
 * a bonus in February, a raise from April, June's payment moved. As rows, every edit is a row
 * write (ten of the twelve) and 2027 isn't there yet. With PayRule, four records are stored
 * whatever the range, and the same amounts are computed from them, 2027 included.
 */
export function RowsVsRule() {
	return (
		<figure className="rvr">
			<div className="rvr-axis" aria-hidden="true" data-pagefind-ignore>
				{MONTHS.map((m) => (
					<span key={m} className="rvr-month">
						{m}
					</span>
				))}
				<span>2027</span>
			</div>
			<div className="rvr-side">
				<p className="rvr-label">
					<span className="rvr-cross" aria-hidden="true">
						×
					</span>
					Stored as rows
					<span className="rvr-count">12 rows, more every month</span>
				</p>
				<ol className="rvr-track" data-pagefind-ignore>
					{MONTHS.map((m, i) => (
						<li
							key={m}
							className="rvr-row"
							data-mark={markOf(i)}
							title={`${m}: a stored row of ${AMOUNTS[i] ?? 0}${markOf(i) ? ", written again by an edit" : ""}`}
						>
							{short(AMOUNTS[i] ?? 0)}
						</li>
					))}
					<li className="rvr-row is-missing" title="2027: not written yet">
						?
					</li>
				</ol>
				<p className="rvr-note">
					Each edit writes rows: the bonus one, the move one, the raise nine
					(April to December). January 2027 isn't there until a job writes it.
				</p>
			</div>
			<div className="rvr-side">
				<p className="rvr-label">
					<span className="rvr-tick" aria-hidden="true">
						✓
					</span>
					Stored with PayRule
					<span className="rvr-count">4 records, for any range</span>
				</p>
				<div className="rvr-track rvr-rule" data-pagefind-ignore>
					<span
						className="rvr-segment is-rule"
						style={{ gridColumn: "1 / 14" }}
					>
						<span>rule: monthly, 1,000</span>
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
					<span
						className="rvr-segment"
						data-mark="edited"
						style={{ gridColumn: "4 / 14" }}
					>
						<span>from Apr: 1,100</span>
					</span>
				</div>
				<ol className="rvr-track rvr-computed" data-pagefind-ignore>
					{MONTHS.map((m, i) => (
						<li
							key={m}
							className="rvr-row is-computed"
							title={`${m}: ${AMOUNTS[i] ?? 0}, computed`}
						>
							{short(AMOUNTS[i] ?? 0)}
						</li>
					))}
					<li className="rvr-row is-computed" title="2027: 1,100, computed">
						1.1k
					</li>
				</ol>
				<p className="rvr-note">
					The same amounts, computed from those four records when a month is
					asked for, 2027's included. Nothing is stored per month.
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
	{ label: "Compile a simple series", us: 0.5 },
	{ label: "One month of a monthly series started in 1990", us: 1.2 },
	{ label: "The same month in the year 2500", us: 1.2 },
	{ label: "next() from a date in 2026", us: 1.1 },
	{ label: "One payment among 10,000 changes", us: 0.3 },
	{ label: "One day after 10,000 changes", us: 0.5 },
	{ label: "Neighbours of 2,000 orphans among 2,000 changes", us: 1_100 },
	{ label: "A schedule diff after 100 shared years", us: 332.1 },
	{ label: "Next five from 100 daily schedules", us: 74 },
	{ label: "Invoices due in March with 90 business days of grace", us: 18.2 },
	{ label: "One month of a daily series started in 1990", us: 2.9 },
	{ label: "Compile a series with 432 exceptions and 35 changes", us: 173 },
	{ label: "One month of that series", us: 1.3 },
	{ label: "One month of 10,000 compiled series, merged", us: 12_500 },
	{ label: "The same, compiling all 10,000 in the call", us: 35_800 },
	{ label: "A whole year of 10,000 series (120,000 occurrences)", us: 103_700 },
];

const written = (us: number) => (us >= 1000 ? `~${us / 1000} ms` : `~${us} µs`);

/** The timings as bars on a log scale, so microseconds and milliseconds share one axis. */
export function Timings() {
	const top = Math.log10(Math.max(...TIMINGS.map((t) => t.us)));
	return (
		<figure className="timings">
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
				Median per call across three runs on Node 26.15, macOS arm64, December
				2026. Each run measures the simple series before loading the larger
				examples. The bars use a log scale. Light bars show times of at least
				one millisecond. Run it yourself with <code>pnpm bench</code>.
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
		<ul className="sync-checklist">
			{items.map(({ icon: Icon, title, body, match }) => (
				<li key={title} data-mark={match ? "moved" : "paid"}>
					<span className="sync-icon" aria-hidden="true">
						<Icon size={16} />
					</span>
					<div>
						<p className="sync-title">
							{title}
							<span className="sync-status" data-pagefind-ignore>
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
		<figure className="orphan">
			<div className="orphan-grid" data-pagefind-ignore>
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
