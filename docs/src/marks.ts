// The playground's colour standard: every action and every status maps to one mark, and a mark
// is one colour family (text, hairline, wash) defined once in styles.css as `[data-mark="…"]`.
// The story's steps, the composer's actions, the ledger's badges and row markers, the month
// view and the date cards all take their colour from here, so a colour means one thing.
import type { Op } from "./story";

export type Mark =
	/** Created, undone, restored: no change of state worth a colour. */
	| "neutral"
	/** The paid status (a row that is paid). Marking it paid is an edit, like any patch. */
	| "paid"
	| "overdue"
	/** A date that isn't the rule's: moved, shifted, rolled. */
	| "moved"
	/** A value changed: amount, note, name, tag. */
	| "edited"
	/** The schedule changed from a date on, or paused. */
	| "schedule"
	/** Cancelled occurrences (`cancelled: true`, `until`) and a deleted entry. */
	| "cancelled"
	/** A public holiday: a fact of the calendar, not an action. */
	| "holiday"
	| "today";

/** A step's mark and the word the story shows above it ("moved", "edited", …). */
export function stepMark(op: Op): { mark: Mark; label: string } {
	switch (op.type) {
		case "create":
			return { mark: "neutral", label: "created" };
		case "paid":
			return { mark: "edited", label: op.paid ? "paid" : "unpaid" };
		case "paidUpTo":
			return { mark: "edited", label: "paid" };
		case "editOnly":
			return op.moveTo && Object.keys(op.patch).length === 0
				? { mark: "moved", label: "moved" }
				: { mark: "edited", label: "edited" };
		case "editFollowing":
			return op.days && Object.keys(op.patch).length === 0
				? { mark: "moved", label: "moved" }
				: { mark: "edited", label: "edited" };
		case "editAll":
			return { mark: "edited", label: "edited" };
		case "defer":
			// The payment leaves its date for the end of the series: a date that isn't the rule's.
			return { mark: "moved", label: "postponed" };
		case "deleteOnly":
		case "deleteFollowing":
			return { mark: "cancelled", label: "cancelled" };
		case "removeEntry":
			return { mark: "cancelled", label: "deleted" };
		case "restore":
		case "restoreEntry":
			return { mark: "neutral", label: "restored" };
		case "undo":
			return { mark: "neutral", label: "undone" };
		case "resume":
		case "setPayment":
		case "setSchedule":
		case "scheduleFrom":
			return { mark: "schedule", label: "schedule" };
		case "removeOrphans":
			return { mark: "neutral", label: "cleaned up" };
	}
}

/** The composer's actions, by the mark of the step each one adds. */
export const ACTION_MARK: Record<string, Mark> = {
	amount: "edited",
	note: "edited",
	move: "moved",
	defer: "moved",
	paid: "edited",
	paidUpTo: "edited",
	unpaid: "edited",
	schedule: "schedule",
	delete: "cancelled",
	undo: "neutral",
	restore: "neutral",
};

/**
 * What a ledger row carries, one marker per kind in a fixed order: its own exception (an
 * edit, marked paid included, a move, a cancel), and any "this and following" change that starts at it (its patch
 * edited, a new rule, start or payment policy schedule, a shift moved). The other rows of a
 * change's segment stay unmarked: the change is shown once, where it starts, and its band
 * names it.
 */
export function rowMarks(
	row: {
		cancelled: boolean;
		changeStarts: readonly {
			change: {
				rule?: unknown;
				start?: unknown;
				payment?: unknown;
				shift?: unknown;
				patch?: Record<string, unknown> | null;
			};
		}[];
	},
	exception:
		| {
				moveTo?: unknown;
				dueDate?: unknown;
				patch?: Record<string, unknown> | null;
		  }
		| undefined,
): Mark[] {
	if (row.cancelled) return ["cancelled"];
	const found = new Set<Mark>();
	const edits = (patch: Record<string, unknown> | null | undefined) =>
		Object.keys(patch ?? {}).length > 0;
	if (exception?.moveTo || exception?.dueDate) found.add("moved");
	if (edits(exception?.patch)) found.add("edited");
	for (const { change } of row.changeStarts) {
		if (change.shift) found.add("moved");
		if (edits(change.patch)) found.add("edited");
		if (
			change.rule !== undefined ||
			change.start != null ||
			change.payment !== undefined
		)
			found.add("schedule");
	}
	const order: Mark[] = ["moved", "edited", "schedule"];
	return order.filter((mark) => found.has(mark));
}

export const MARK_LABEL: Record<Mark, string> = {
	neutral: "",
	paid: "paid",
	overdue: "overdue",
	moved: "date moved",
	edited: "edited",
	schedule: "schedule changed",
	cancelled: "cancelled",
	holiday: "holiday",
	today: "today",
};

/**
 * The mark of each line's key in pretty-printed JSON (2-space indent) of PayRule's stored
 * data, by what the key means where it sits: a `patch` and everything in it (`paid` too)
 * edited; an exception's `moveTo` and `dueDate` and a change's `shift` moved, `cancelled`
 * cancelled; a series'
 * `changes` and the schedule fields in them schedule. The entry's own `data` is the baseline:
 * no mark.
 * `root` names the object the text is, when it isn't the whole state ("patch" for a patch).
 */
export function jsonKeyMarks(
	lines: readonly string[],
	root?: string,
): (Mark | undefined)[] {
	const open: { indent: number; key: string }[] = root
		? [{ indent: -1, key: root }]
		: [];
	return lines.map((line) => {
		const indent = line.length - line.trimStart().length;
		while (open.length > 0 && (open.at(-1)?.indent ?? -1) >= indent) open.pop();
		const key = /^\s*"([^"]+)":/.exec(line)?.[1];
		const inside = open.map((o) => o.key);
		let mark: Mark | undefined;
		if (key && !inside.includes("data")) {
			if (key === "patch" || inside.includes("patch")) mark = "edited";
			else if (key === "moveTo" || key === "dueDate" || key === "shift")
				mark = "moved";
			else if (key === "cancelled") mark = "cancelled";
			else if (key === "changes" || inside.includes("changes"))
				mark = "schedule";
		}
		if (/[{[]\s*$/.test(line))
			open.push({ indent, key: key ?? inside.at(-1) ?? "" });
		return mark;
	});
}
