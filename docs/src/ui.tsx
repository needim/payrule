// Thin wrappers that put ui-sdk's parts together the way the playground uses them.
import { isComposing } from "@ui-sdk/core";
import { Button } from "@ui-sdk/react/button";
import { ChevronDown, Minus, Play, Plus, X } from "lucide-react";
import {
	DatePicker,
	DatePickerContent,
	DatePickerInput,
	DatePickerTrigger,
} from "@ui-sdk/react/date-picker";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@ui-sdk/react/dialog";
import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import {
	Menu,
	MenuContent,
	MenuGroup,
	MenuGroupLabel,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
} from "@ui-sdk/react/menu";
import {
	SegmentedControl,
	SegmentedControlIndicator,
	SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectItemIndicator,
	SelectTrigger,
	SelectValue,
} from "@ui-sdk/react/select";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import {
	Tooltip,
	TooltipContent,
	TooltipShortcut,
	TooltipTrigger,
} from "@ui-sdk/react/tooltip";
import { Fragment, type ReactNode, useCallback, useId, useState } from "react";
import { IntegerField, useAmountEditing } from "./numeric-fields";
import { wholeLira } from "./lira";
import { formatMoney } from "./support";

export interface Option<T extends string> {
	value: T;
	label: string;
	/** A colour mark (src/marks.ts) shown as a dot before the label in a list. */
	mark?: string;
	/** An image before the label in a segmented control (a person's avatar). */
	image?: string;
}

/** One choice out of a few, always one checked. */
export function Segmented<T extends string>({
	value,
	options,
	onChange,
	label,
}: {
	value: T;
	options: readonly Option<T>[];
	onChange: (value: T) => void;
	label: string;
}) {
	return (
		<SegmentedControl
			aria-label={label}
			value={value}
			onValueChange={(next) => {
				if (next !== null) onChange(next as T);
			}}
		>
			<SegmentedControlIndicator />
			{options.map((o) => (
				<SegmentedControlItem key={o.value} value={o.value}>
					{o.image && (
						<img
							className="avatar"
							src={o.image}
							width={16}
							height={16}
							alt=""
						/>
					)}
					{o.label}
				</SegmentedControlItem>
			))}
		</SegmentedControl>
	);
}

/** Several toggles, any number pressed. */
export function Chips<T extends string>({
	value,
	options,
	onChange,
	label,
	className,
}: {
	value: readonly T[];
	options: readonly Option<T>[];
	onChange: (value: T[]) => void;
	label: string;
	className?: string;
}) {
	return (
		<ToggleGroup
			multiple
			aria-label={label}
			className={className ? `chips ${className}` : "chips"}
			value={[...value]}
			onValueChange={(next) => onChange(next as T[])}
		>
			{options.map((o) => (
				<Toggle key={o.value} value={o.value} className="chip">
					{o.label}
				</Toggle>
			))}
		</ToggleGroup>
	);
}

/** A select over string options. */
export function Choice<T extends string>({
	value,
	options,
	onChange,
	label,
	disabled,
	className,
}: {
	value: T;
	options: readonly Option<T>[];
	onChange: (value: T) => void;
	label: string;
	disabled?: boolean;
	className?: string;
}) {
	return (
		<Select
			items={options.map((o) => ({ value: o.value, label: o.label }))}
			value={value}
			disabled={disabled ?? false}
			onValueChange={(next) => {
				if (typeof next === "string") onChange(next as T);
			}}
		>
			<SelectTrigger aria-label={label} className={className}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent className={className}>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.mark && (
							<span
								className="mark-dot"
								data-mark={o.mark}
								aria-hidden="true"
							/>
						)}
						{o.label}
						<SelectItemIndicator />
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** Amount buttons change the price by a convenient increment. A typed price never snaps to it. */
export function MoneyField({
	value,
	onChange,
	step,
}: {
	value: string;
	onChange: (text: string) => void;
	step: number;
}) {
	const [typing, setTyping] = useState(false);
	const errorId = useId();
	const amount = wholeLira(value, "tr-TR");
	const editing = useAmountEditing(
		() => {
			setTyping(true);
			if (amount !== null && String(amount) !== value) onChange(String(amount));
		},
		() => setTyping(false),
	);
	const change = (delta: number) => {
		if (amount !== null && Number.isSafeInteger(amount + delta))
			onChange(String(Math.max(0, amount + delta)));
	};
	return (
		<div className="money">
			<div className="money-controls">
				<Button
					type="button"
					aria-label="Decrease amount"
					disabled={!amount}
					onClick={() => change(-step)}
				>
					<Minus size={14} />
				</Button>
				<Input
					aria-label="Amount"
					aria-invalid={amount === null}
					aria-describedby={amount === null ? errorId : undefined}
					inputMode="numeric"
					autoComplete="off"
					value={typing || amount === null ? value : formatMoney(amount)}
					{...editing}
					onValueChange={onChange}
					onKeyDown={(event) => {
						if (isComposing(event)) return;
						if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
						event.preventDefault();
						change(event.key === "ArrowUp" ? step : -step);
					}}
				/>
				<Button
					type="button"
					aria-label="Increase amount"
					disabled={amount === null || !Number.isSafeInteger(amount + step)}
					onClick={() => change(step)}
				>
					<Plus size={14} />
				</Button>
			</div>
			{amount === null && (
				<span role="alert" className="hint" data-mark="overdue" id={errorId}>
					Enter whole liras, e.g. 1250.
				</span>
			)}
		</div>
	);
}

export function NumberField({
	value,
	onChange,
	onValidityChange,
	label,
	min,
	max,
}: {
	value: number;
	onChange: (value: number) => void;
	onValidityChange: (valid: boolean) => void;
	label: string;
	min: number;
	max: number;
}) {
	return (
		<IntegerField
			value={value}
			onChange={onChange}
			onValidityChange={onValidityChange}
			min={min}
			max={max}
			label={label}
			less={`Decrease ${label.toLowerCase()}`}
			more={`Increase ${label.toLowerCase()}`}
			error={`Enter a whole number from ${min} to ${max}.`}
		/>
	);
}

/** An ISO date with a calendar popup. */
export function DateField({
	value,
	onChange,
	label,
	disabled,
	required = false,
}: {
	value: string;
	onChange: (value: string) => void;
	label: string;
	disabled?: boolean;
	required?: boolean;
}) {
	const [empty, setEmpty] = useState(false);
	return (
		<>
			<DatePicker
				required={required}
				value={required && empty ? null : value}
				onValueChange={(next) => {
					setEmpty(next === null);
					if (typeof next === "string") onChange(next);
				}}
				disabled={disabled ?? false}
				locale="en-GB"
				weekStartsOn={1}
				closeOnSelect
			>
				<DatePickerInput aria-label={label} />
				<DatePickerTrigger aria-label={`Choose ${label.toLowerCase()}`} />
				<DatePickerContent />
			</DatePicker>
			{required && (
				<FieldError className="error">Enter a valid date.</FieldError>
			)}
		</>
	);
}

/** A labelled text input. */
export function TextField({
	label,
	value,
	onChange,
	placeholder,
	disabled,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	disabled?: boolean;
}) {
	return (
		<Field className="field" disabled={disabled ?? false}>
			<FieldLabel className="label">{label}</FieldLabel>
			<Input
				value={value}
				onValueChange={onChange}
				{...(placeholder && { placeholder })}
			/>
		</Field>
	);
}

/** A labelled slot for any control. */
export function Labelled({
	label,
	children,
	inline,
}: {
	label: string;
	children: ReactNode;
	inline?: boolean;
}) {
	return (
		<Field className={inline ? "field inline" : "field"}>
			<FieldLabel className="label">{label}</FieldLabel>
			{children}
		</Field>
	);
}

/**
 * A split button: the main part plays the sample story, the arrow opens the others. The menu is
 * two panes: the stories by group on the left, one line each, and on the right a preview of the
 * one under the pointer or keyboard, so the list stays short and the detail is still there.
 */
export function ScenarioButton({
	scenarios,
	groups,
	preview,
	onPlay,
	onPick,
}: {
	scenarios: readonly {
		id: string;
		group: string;
		name: string;
		shows: string;
	}[];
	/** The menu's sections, in order; a scenario sits under the one its `group` names. */
	groups: readonly { id: string; label: string }[];
	/** The preview pane for a story. */
	preview: (id: string) => ReactNode;
	onPlay: () => void;
	onPick: (id: string) => void;
}) {
	const [active, setActive] = useState(scenarios[0]?.id ?? "");
	// The menu marks the item under the pointer or keyboard with data-highlighted; follow it.
	const watch = useCallback((list: HTMLElement | null) => {
		if (!list) return;
		const sync = () => {
			const el = list.querySelector<HTMLElement>(
				'[data-slot="menu-item"][data-highlighted]',
			);
			if (el?.dataset.id) setActive(el.dataset.id);
		};
		const observer = new MutationObserver(sync);
		observer.observe(list, {
			subtree: true,
			attributes: true,
			attributeFilter: ["data-highlighted"],
		});
		return () => observer.disconnect();
	}, []);

	return (
		<div className="split">
			<Button
				data-variant="solid"
				onClick={onPlay}
				aria-label="Play sample story"
			>
				<Play className="lead-icon" size={13} aria-hidden="true" />
				<span className="wide-only">Play sample story</span>
				<span className="narrow-only" aria-hidden="true">
					Sample
				</span>
			</Button>
			<Menu onAction={(id) => onPick(id)}>
				<MenuTrigger
					className="button"
					data-variant="solid"
					aria-label="More stories"
				>
					<ChevronDown size={14} aria-hidden="true" />
				</MenuTrigger>
				<MenuContent align="end" sideOffset={6} className="scenarios">
					<div className="scenario-list" ref={watch}>
						{groups.map((g, i) => (
							<Fragment key={g.id}>
								{i > 0 && <MenuSeparator />}
								<MenuGroup>
									<MenuGroupLabel className="label scenario-group">
										{g.label}
									</MenuGroupLabel>
									{scenarios
										.filter((s) => s.group === g.id)
										.map((s) => (
											<MenuItem
												key={s.id}
												value={s.id}
												label={s.name}
												data-id={s.id}
												className={s.id === active ? "is-active" : undefined}
											>
												{s.name}
											</MenuItem>
										))}
								</MenuGroup>
							</Fragment>
						))}
					</div>
					<aside className="scenario-preview" aria-live="polite">
						{preview(active)}
					</aside>
				</MenuContent>
			</Menu>
		</div>
	);
}

/** True while focus is in a text field, where ⌘Z belongs to the field's own undo. */
const typing = () => {
	const el = document.activeElement;
	return (
		el instanceof HTMLTextAreaElement ||
		(el instanceof HTMLInputElement &&
			!["checkbox", "radio"].includes(el.type)) ||
		(el instanceof HTMLElement && el.isContentEditable)
	);
};

/**
 * A button bound to keyboard shortcuts, its tooltip naming what it will do and showing the
 * keys. When it can't act it stays focusable (aria-disabled), so the tooltip still explains.
 */
export function ShortcutButton({
	keys,
	alsoKeys,
	hint,
	disabled,
	onPress,
	children,
}: {
	keys: string;
	/** More keys for the same action, bound but not shown, like Ctrl+Y for redo. */
	alsoKeys?: string;
	hint: string;
	disabled: boolean;
	onPress: () => void;
	children: ReactNode;
}) {
	const press = () => {
		if (!disabled) onPress();
	};
	const options = { description: hint, when: () => !typing() };
	useShortcut(keys, press, options);
	useShortcut(alsoKeys ?? null, press, options);
	return (
		<Tooltip shortcut={keys}>
			<TooltipTrigger
				className="button"
				aria-disabled={disabled || undefined}
				onClick={press}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent className="tooltip">
				{hint}
				<TooltipShortcut />
			</TooltipContent>
		</Tooltip>
	);
}

/** One line of a form sheet: a mono label in a fixed column, the control beside it. */
export function FieldRow({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<Field className="row">
			<FieldLabel className="label">{label}</FieldLabel>
			<div className="row-control">{children}</div>
		</Field>
	);
}

/** A modal dialog that is open while it's rendered; closing calls `onClose`. */
export function Modal({
	title,
	subtitle,
	onClose,
	children,
	wide,
}: {
	title: string;
	subtitle?: ReactNode;
	onClose: () => void;
	children: ReactNode;
	wide?: boolean;
}) {
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent className={wide ? "dialog wide" : "dialog"}>
				<header>
					<div>
						<DialogTitle render={<h3 />}>{title}</DialogTitle>
						{subtitle && (
							<DialogDescription className="muted">
								{subtitle}
							</DialogDescription>
						)}
					</div>
					<DialogClose className="icon" aria-label="Close">
						<X size={16} aria-hidden="true" />
					</DialogClose>
				</header>
				{children}
			</DialogContent>
		</Dialog>
	);
}

export { Button };
