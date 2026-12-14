import { Button } from "@ui-sdk/react/button";
import {
	DatePicker,
	DatePickerContent,
	DatePickerInput,
	DatePickerTrigger,
} from "@ui-sdk/react/date-picker";
import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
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
import {
	ChevronRight,
	Infinity as InfinityIcon,
	type LucideIcon,
} from "lucide-react";
import {
	IntegerField,
	useAmountEditing,
} from "../../docs/src/numeric-fields.tsx";
import { wholeLira } from "../../docs/src/lira.ts";
import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useEffect,
	useState,
} from "react";

import type { Installment } from "./ledger.ts";

export function Count({ count }: { count: Installment | null }) {
	if (!count) return null;
	return (
		<span className="mw-installment mw-mono">
			{count.number}/
			{count.total ?? (
				// The font's ∞ is too small to read at this size.
				<InfinityIcon size="1.25em" strokeWidth={2} aria-label="∞" />
			)}
		</span>
	);
}

export function useScrolledPast(
	ref: RefObject<HTMLElement | null>,
	scroller = ".mw-main",
): boolean {
	const [past, setPast] = useState(false);
	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		const watch = new IntersectionObserver(
			([entry]) => {
				// A hidden tab's panel has no box: that isn't "scrolled past".
				if (!entry || entry.boundingClientRect.height === 0) return;
				setPast(
					!entry.isIntersecting &&
						entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0),
				);
			},
			{ root: node.closest(scroller) },
		);
		watch.observe(node);
		return () => watch.disconnect();
	}, [ref, scroller]);
	return past;
}

export const personOption = (name: string) => ({
	value: name,
	label: name,
	avatar: true,
});
interface Option<T extends string> {
	value: T;
	label: string;
	avatar?: boolean;
}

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
					{o.avatar && <Avatar person={o.value} size={18} />}
					{o.label}
				</SegmentedControlItem>
			))}
		</SegmentedControl>
	);
}

export function Choice<T extends string>({
	value,
	options,
	onChange,
	label,
}: {
	value: T;
	options: readonly Option<T>[];
	onChange: (value: T) => void;
	/** Its name when no row labels it. */
	label?: string;
}) {
	return (
		<Select
			items={options.map((o) => ({ value: o.value, label: o.label }))}
			value={value}
			onValueChange={(next) => {
				if (typeof next === "string") onChange(next as T);
			}}
		>
			<SelectTrigger {...(label && { "aria-label": label })}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
						<SelectItemIndicator />
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

export function Group({
	title,
	note,
	children,
}: {
	title?: ReactNode;
	note?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="mw-group">
			{title && <h3 className="mw-group-title">{title}</h3>}
			<div className="mw-group-body">{children}</div>
			{note && <div className="mw-group-note">{note}</div>}
		</section>
	);
}

export function Fact({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<div className="mw-line">
			<span>{label}</span>
			<span className="mw-line-value">{children}</span>
		</div>
	);
}

export function Line({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<Field className="mw-line">
			<FieldLabel>{label}</FieldLabel>
			<div className="mw-line-control">{children}</div>
		</Field>
	);
}

export function ActionRow({
	icon: Icon,
	children,
	onPress,
	danger,
	disabled,
}: {
	icon: LucideIcon;
	children: ReactNode;
	onPress: () => void;
	danger?: boolean;
	disabled?: boolean;
}) {
	return (
		<Button
			className="mw-action"
			data-danger={danger || undefined}
			disabled={disabled ?? false}
			onClick={onPress}
		>
			<Icon size={18} aria-hidden="true" />
			<span>{children}</span>
			{!danger && (
				<ChevronRight className="mw-chevron" size={16} aria-hidden="true" />
			)}
		</Button>
	);
}

/**
 * For a figure that must stay on one line: the number of characters, which `.mw-fit` in
 * `demo.css` turns into a font size that fits the container.
 */
export const fit = (text: string): CSSProperties =>
	({ "--chars": text.length }) as CSSProperties;

export const MAX_NAME = 60;

/** Only whole liras fit the ledger. Never round or reinterpret a partly typed decimal. */
export function parseAmount(text: string, locale: string): number {
	const amount = wholeLira(text, locale);
	return amount !== null && amount <= 999_999_999 ? amount : 0;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function initial(name: string): string {
	for (const { segment } of graphemes.segment(name.trim()))
		return segment.toLocaleUpperCase();
	return "?";
}

export function Avatar({
	person,
	size = 16,
}: {
	person: string;
	size?: number;
}) {
	const [missing, setMissing] = useState(false);
	if (missing)
		return (
			<span
				className="mw-avatar mw-avatar-initial"
				style={{ width: size, height: size, fontSize: size * 0.56 }}
				aria-hidden="true"
			>
				{initial(person)}
			</span>
		);
	return (
		<img
			className="mw-avatar"
			src={`${import.meta.env.BASE_URL}avatars/${person.toLowerCase()}.svg`}
			width={size}
			height={size}
			alt=""
			onError={() => setMissing(true)}
		/>
	);
}

export function AmountInput({
	value,
	onChange,
	locale,
	label,
	sign,
	error,
	required = false,
}: {
	value: number;
	onChange: (value: number) => void;
	locale: string;
	label: string;
	error: string;
	required?: boolean;
	sign?: string;
}) {
	// Preserve the exact keystrokes, including invalid input, until the user corrects it.
	const [raw, setRaw] = useState<string | null>(null);
	const text =
		raw ?? (value ? new Intl.NumberFormat(locale).format(value) : "");
	const invalid = !value && (required || text.length > 0);
	const editing = useAmountEditing(
		() => {
			if (value) setRaw(String(value));
		},
		() => {
			if (value) setRaw(null);
		},
	);
	return (
		<Field
			className="mw-amount"
			invalid={invalid}
			style={fit(`${sign ?? ""}₺${text}`)}
		>
			<FieldLabel>{label}</FieldLabel>
			<div className="mw-amount-control">
				<span className="mw-amount-sign" aria-hidden="true">
					{sign}₺
				</span>
				<Input
					value={text}
					placeholder="0"
					inputMode="numeric"
					autoComplete="off"
					onValueChange={(next) => {
						setRaw(next);
						onChange(parseAmount(next, locale));
					}}
					enterKeyHint="done"
					{...editing}
				/>
			</div>
			<FieldError className="mw-error">{error}</FieldError>
		</Field>
	);
}

export function CountInput({
	value,
	onChange,
	onValidityChange,
	less,
	more,
	error,
}: {
	value: number;
	onChange: (value: number) => void;
	onValidityChange: (valid: boolean) => void;
	less: string;
	more: string;
	error: string;
}) {
	return (
		<IntegerField
			className="mw-count"
			value={value}
			onChange={onChange}
			onValidityChange={onValidityChange}
			min={0}
			max={600}
			less={less}
			more={more}
			error={error}
		/>
	);
}

export function DateInput({
	value,
	onChange,
	label,
	locale,
	error,
}: {
	value: string;
	onChange: (value: string) => void;
	label: string;
	locale: string;
	error: string;
}) {
	const [empty, setEmpty] = useState(false);
	return (
		<>
			<DatePicker
				required
				value={empty ? null : value}
				onValueChange={(next) => {
					setEmpty(next === null);
					if (typeof next === "string") onChange(next);
				}}
				locale={locale}
				weekStartsOn={1}
				closeOnSelect
			>
				<DatePickerInput />
				<DatePickerTrigger aria-label={label} />
				<DatePickerContent />
			</DatePicker>
			<FieldError className="mw-error">{error}</FieldError>
		</>
	);
}
