import { stepBy, stepFromKey } from "@ui-sdk/core/number";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { Minus, Plus } from "lucide-react";
import {
	type FocusEvent,
	type PointerEvent,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { decimalDigits } from "./lira";

export function useAmountEditing(start: () => void, stop: () => void) {
	const touch = useRef(false);
	return {
		onPointerDown(event: PointerEvent<HTMLInputElement>) {
			touch.current = event.pointerType === "touch";
		},
		onFocus(event: FocusEvent<HTMLInputElement>) {
			// Finish ungrouping before selecting. On iOS a touch selection can interrupt the keyboard.
			flushSync(start);
			if (!touch.current) event.currentTarget.select();
		},
		onBlur() {
			touch.current = false;
			stop();
		},
	};
}

export function wholeNumber(text: string, min: number, max: number) {
	const digits = decimalDigits(text.trim());
	if (!/^\d+$/.test(digits)) return null;
	const n = Number(digits);
	return Number.isSafeInteger(n) && min <= n && n <= max ? n : null;
}

// NumberInput rounds and clamps on blur. Keep invalid text visible until it is corrected.
export function IntegerField({
	value,
	min,
	max,
	label,
	less,
	more,
	error,
	onChange,
	onValidityChange,
	className,
}: {
	value: number;
	min: number;
	max: number;
	label?: string;
	less: string;
	more: string;
	error: string;
	onChange: (value: number) => void;
	onValidityChange: (valid: boolean) => void;
	className?: string;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const composing = useRef(false);
	const errorId = useId();
	const text = draft ?? String(value);
	const parsed = wholeNumber(text, min, max);
	const invalid = parsed === null;

	// An optional field stops blocking save when another choice hides it.
	useEffect(() => () => onValidityChange(true), [onValidityChange]);

	const edit = (next: string) => {
		setDraft(next);
		if (composing.current) return;
		const n = wholeNumber(next, min, max);
		onValidityChange(n !== null);
		if (n !== null) onChange(n);
	};
	return (
		<div className={className}>
			<div className="integer-controls">
				<Button
					type="button"
					tabIndex={-1}
					aria-label={less}
					disabled={invalid || parsed <= min}
					onClick={() => edit(String(value - 1))}
				>
					<Minus size={14} />
				</Button>
				<Input
					role="spinbutton"
					aria-label={label}
					aria-valuemin={min}
					aria-valuemax={max}
					aria-valuenow={parsed ?? undefined}
					aria-invalid={invalid}
					aria-describedby={invalid ? errorId : undefined}
					inputMode="numeric"
					autoComplete="off"
					value={text}
					onValueChange={edit}
					onCompositionStart={() => {
						composing.current = true;
						onValidityChange(false);
					}}
					onCompositionEnd={(event) => {
						composing.current = false;
						edit(event.currentTarget.value);
					}}
					onBlur={() => {
						if (!invalid && !composing.current) setDraft(null);
					}}
					onKeyDown={(event) => {
						if (invalid || composing.current) return;
						const move = stepFromKey(event, { arrows: "vertical" });
						if (!move) return;
						event.preventDefault();
						edit(String(stepBy(parsed, move, { min, max, step: 1 })));
					}}
				/>
				<Button
					type="button"
					tabIndex={-1}
					aria-label={more}
					disabled={invalid || parsed >= max}
					onClick={() => edit(String(value + 1))}
				>
					<Plus size={14} />
				</Button>
			</div>
			{invalid && (
				<span id={errorId} className="integer-error" role="alert">
					{error}
				</span>
			)}
		</div>
	);
}
