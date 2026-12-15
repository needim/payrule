import { expect, it } from "vite-plus/test";
import {
	appendStep,
	type History,
	recordStory,
	redoStory,
	undoStory,
} from "./history";
import { newStory, type Step } from "./story";

it("resets drafts when restarting the same story without changing its shared steps", () => {
	const create: Step = { op: { type: "create" }, text: "Created" };
	const initial: History = { now: newStory([create]), past: [], future: [] };
	const restart = recordStory(initial, "Start over", newStory([create]));
	expect(restart.now.steps).toEqual(initial.now.steps);
	expect(restart.now.editorKey).not.toBe(initial.now.editorKey);
	expect(undoStory(restart).now).toEqual(initial.now);
	expect(redoStory(undoStory(restart)).now).toEqual(restart.now);
	const added = appendStep(restart.now, {
		op: { type: "removeEntry" },
		text: "Deleted",
	});
	expect(recordStory(restart, "Delete", added).now.editorKey).toBe(
		restart.now.editorKey,
	);
});

it("keeps the visible ledger length through edits and restores each story's own length", () => {
	const create: Step = {
		op: { type: "create" },
		text: "Created",
	};
	const initial: History = { now: newStory([create]), past: [], future: [] };
	const history = recordStory(
		initial,
		"Paid",
		appendStep(initial.now, {
			op: { type: "paid", date: "2026-05-01", paid: true },
			text: "Paid",
		}),
	);
	const expanded = { ...history, now: { ...history.now, limit: 30 } };
	const undone = undoStory(expanded);
	expect(undone.now.limit).toBe(30);
	expect(redoStory(undone).now).toEqual(expanded.now);
	const switched = recordStory(expanded, "Switch", newStory([create]));
	expect(switched.now.limit).toBeUndefined();
	const other = { ...switched, now: { ...switched.now, limit: 42 } };
	expect(undoStory(other).now).toEqual(expanded.now);
	expect(redoStory(undoStory(other)).now).toEqual(other.now);
});
