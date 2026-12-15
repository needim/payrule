import type { Step } from "./story";

/** The story at one moment: its steps and the one being viewed. */
export interface Story {
	steps: Step[];
	selected: number;
	limit?: number;
	editorKey?: number;
}

/** Undo/redo over the story. Each entry keeps the story before (or after) a change and its name. */
export interface History {
	now: Story;
	past: { story: Story; label: string }[];
	future: { story: Story; label: string }[];
}

const HISTORY_LIMIT = 200;

/** Editing an earlier step starts a new branch of the story. */
export function appendStep(now: Story, step: Step): Story {
	return {
		...now,
		steps: [...now.steps.slice(0, now.selected + 1), step],
		selected: now.selected + 1,
	};
}

// Navigating within the same story keeps any rows expanded since the edit.
function restore(current: Story, target: Story): Story {
	if (current.steps[0] !== target.steps[0] || current.limit === undefined)
		return target;
	return { ...target, limit: current.limit };
}

export function recordStory(h: History, label: string, story: Story): History {
	// Starting over discards unsaved form values even if the steps are identical.
	if (story.steps[0] !== h.now.steps[0])
		story = { ...story, editorKey: (h.now.editorKey ?? 0) + 1 };
	if (JSON.stringify(story) === JSON.stringify(h.now)) return h;
	return {
		now: story,
		past: [...h.past, { story: h.now, label }].slice(-HISTORY_LIMIT),
		future: [],
	};
}

export function undoStory(h: History): History {
	const last = h.past.at(-1);
	if (!last) return h;
	return {
		now: restore(h.now, last.story),
		past: h.past.slice(0, -1),
		future: [{ story: h.now, label: last.label }, ...h.future],
	};
}

export function redoStory(h: History): History {
	const [next, ...rest] = h.future;
	if (!next) return h;
	return {
		now: restore(h.now, next.story),
		past: [...h.past, { story: h.now, label: next.label }],
		future: rest,
	};
}
