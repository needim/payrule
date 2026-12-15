import {
	useCallback,
	useReducer,
	useRef,
	useMemo,
	useState,
	useEffect,
	useLayoutEffect,
} from "react";
import { toast } from "@ui-sdk/react/toast";
import { formatters } from "./i18n.ts";
import type { Entry } from "./model.ts";
import {
	type Action,
	clearPending,
	keepPending,
	ledgerChanged,
	ledgerOf,
	load,
	reduce,
	save,
	saveInTurn,
	type SaveIssue,
	type State,
	storedLedger,
	unchangedLedger,
} from "./store.ts";

export function useLedger(today: string, fixed?: State) {
	const [state, update] = useReducer(
		reduce,
		today,
		(day) => fixed ?? load(day),
	);
	const source = useRef(state.source ?? null);
	const message = useRef<string | undefined>(undefined);
	const [issue, setIssue] = useState<SaveIssue | null>(null);
	const [outdated, setOutdated] = useState(false);
	const [attempt, attemptSave] = useReducer((n: number) => n + 1, 0);
	const dispatch = useCallback((action: Action, text?: string) => {
		message.current = text;
		update(action);
	}, []);
	const f = useMemo(
		() => formatters(state.lang, state.unreadable),
		[state.lang, state.unreadable],
	);
	useEffect(() => {
		if (state.calendarConflict === "undo") toast(f.t.calendarRestored);
	}, [state.calendarConflict, f.t.calendarRestored]);

	const temporary = Boolean(fixed || state.unreadable);
	useEffect(() => {
		if (temporary) return;
		const check = () => {
			const current = storedLedger();
			if (current === undefined) return;
			// Both tabs may have made the same edit after a conflict. Adopt
			// the matching bytes without writing anything to shared storage.
			if (issue === "stale" && current === JSON.stringify(ledgerOf(state))) {
				source.current = current;
				setIssue(null);
				toast.dismiss("edit");
			}
			setOutdated(ledgerChanged(source.current, state, current));
		};
		window.addEventListener("storage", check);
		window.addEventListener("focus", check);
		document.addEventListener("visibilitychange", check);
		check();
		return () => {
			window.removeEventListener("storage", check);
			window.removeEventListener("focus", check);
			document.removeEventListener("visibilitychange", check);
		};
	}, [temporary, state, issue]);
	useLayoutEffect(() => {
		let active = true;
		const preserve = () => keepPending(state, source.current);
		const finish = (problem: SaveIssue | null) => {
			if (!active) return;
			window.removeEventListener("pagehide", preserve);
			setIssue(problem);
			const text = message.current;
			message.current = undefined;
			if (!text) return;
			toast(problem ? f.t.notSaved : text, {
				id: "edit",
				action: {
					label: f.t.undo,
					onAction: () => dispatch({ type: "undo" }),
				},
			});
		};
		if (temporary) finish(null);
		else {
			clearPending();
			window.addEventListener("pagehide", preserve);
			saveInTurn(
				() => {
					if (!active) return;
					const result = save(state, source.current);
					if (result.status === "saved") {
						source.current = result.source;
						setOutdated(false);
					} else if (result.status === "outdated") {
						setOutdated(true);
						message.current = undefined;
					}
					finish(
						result.status === "stale" || result.status === "failed"
							? result.status
							: null,
					);
				},
				() => finish("failed"),
			);
		}
		return () => {
			active = false;
			window.removeEventListener("pagehide", preserve);
		};
	}, [state, temporary, attempt, f, dispatch]);
	const apply = useCallback(
		(entry: Entry, text: string) => {
			dispatch({ type: "put", entry }, text);
		},
		[dispatch],
	);

	const canReload =
		outdated && !issue && unchangedLedger(state, source.current);
	const retry = () => {
		toast.dismiss("edit");
		attemptSave();
	};
	return { state, dispatch, apply, issue, outdated, canReload, retry, f };
}
