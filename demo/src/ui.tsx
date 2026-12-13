// ui-sdk's parts put together the way this app uses them: grouped lists of rows, as a phone's
// settings are laid out, with the control at the end of its row.
import { bindViewport } from "@ui-sdk/core";
import { Button } from "@ui-sdk/react/button";
import {
	DatePicker,
	DatePickerContent,
	DatePickerInput,
	DatePickerTrigger,
} from "@ui-sdk/react/date-picker";
import {
	Drawer,
	DrawerBackdrop,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerTitle,
} from "@ui-sdk/react/drawer";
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
import { ChevronRight, type LucideIcon, X } from "lucide-react";
import {
	IntegerField,
	useAmountEditing,
} from "../../docs/src/numeric-fields.tsx";
import { wholeLira } from "../../docs/src/lira.ts";
import {
	type CSSProperties,
	type ReactNode,
	useCallback,
	useRef,
	useState,
} from "react";

export interface Option<T extends string> {
	value: T;
	label: string;
	image?: string;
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
					{o.image && (
						<img
							className="mw-avatar"
							src={o.image}
							width={18}
							height={18}
							alt=""
						/>
					)}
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

/** Rows that belong together, on one raised surface, with a title above and a note below. */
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

/** One row of a group: its label at the start, its control at the end, named by the label. */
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

/** A row that does something when pressed: an icon, what it does, and a chevron. */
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
	/** The row stays where it is and can't be pressed, so the list keeps its shape. */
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

/** The first character of a name as it is read (an emoji or an accented letter whole). */
function initial(name: string): string {
	for (const { segment } of graphemes.segment(name.trim()))
		return segment.toLocaleUpperCase();
	return "?";
}

/** A person's picture; their initial when there is no picture for the name. */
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

/** The amount as the form's headline: one large figure to type over. */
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
	/** "+" or "−" before the figure. */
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

/**
 * On a touch screen the drawer moves by native scrolling, and it only counts as closed once
 * that scroll has come to rest: for about half a second after a flick down its scroller still
 * covers the screen, so a finger put down to scroll the list drags the sheet back up instead.
 * This marks the scroller while it travels toward closed with no finger on it, and `demo.css`
 * lets touches through it then (`[data-leaving]`). The drawer itself is left alone: closing it
 * from here, mid-flight, makes it jump. A ref for the content.
 */
function useLetGoWhileLeaving(
	onLeaving: (leaving: boolean) => void,
): (node: HTMLElement | null) => void {
	const leaving = useRef(onLeaving);
	leaving.current = onLeaving;
	const stop = useRef<(() => void) | null>(null);
	return useCallback((node) => {
		stop.current?.();
		stop.current = null;
		const scroller = node?.closest<HTMLElement>(
			'[data-slot="drawer-viewport"]',
		);
		if (!scroller) return;
		let touching = false;
		let released = 0;
		let last = scroller.scrollTop;
		let timer = 0;
		const mark = (on: boolean) => {
			clearTimeout(timer);
			if (on !== scroller.hasAttribute("data-leaving")) leaving.current(on);
			scroller.toggleAttribute("data-leaving", on);
			// A marked scroller takes no touches, so nothing but its own scroll can unmark it:
			// if it is still there and not closed a moment later, it wasn't leaving.
			if (on) timer = window.setTimeout(rested, 900);
		};
		const rested = () => {
			if (scroller.scrollTop > 1) mark(false);
		};
		const down = () => {
			touching = true;
			mark(false);
		};
		const up = () => {
			touching = false;
			released = performance.now();
		};
		const scrolled = () => {
			const now = scroller.scrollTop;
			if (now > last + 0.5) mark(false);
			// Only the fall that follows a finger letting go: a sheet also dips by itself, when
			// it settles after opening or its content changes size.
			else if (
				now < last - 0.5 &&
				!touching &&
				performance.now() - released < 1200
			)
				mark(true);
			last = now;
		};
		const options = { passive: true } as const;
		scroller.addEventListener("touchstart", down, options);
		scroller.addEventListener("touchend", up, options);
		scroller.addEventListener("touchcancel", up, options);
		scroller.addEventListener("scroll", scrolled, options);
		scroller.addEventListener("scrollend", rested, options);
		stop.current = () => {
			scroller.removeEventListener("scrollend", rested);
			scroller.removeEventListener("touchstart", down);
			scroller.removeEventListener("touchend", up);
			scroller.removeEventListener("touchcancel", up);
			scroller.removeEventListener("scroll", scrolled);
			mark(false);
		};
	}, []);
}

function bindSheetKeyboard(content: HTMLElement | null) {
	const drawer = content?.parentElement;
	if (!content || !drawer) return;
	const screen = content.closest<HTMLElement>(".mw-screen");
	let height: number | undefined;
	let restingHeight: number | undefined;
	let keyboardOpen = false;
	let settle = 0;
	const stop = bindViewport(content, {
		onChange(viewport) {
			const open = viewport.keyboard > 0;
			if (open) {
				clearTimeout(settle);
				drawer.setAttribute("data-mw-keyboard-layout", "");
			} else if (
				drawer.hasAttribute("data-mw-keyboard-layout") &&
				(keyboardOpen || height !== viewport.height)
			) {
				clearTimeout(settle);
				settle = window.setTimeout(() => {
					drawer.removeAttribute("data-mw-keyboard-layout");
				}, 400);
			}
			const keyboardLayout = drawer.hasAttribute("data-mw-keyboard-layout");
			if (!keyboardLayout) {
				restingHeight = viewport.height;
				screen?.style.setProperty(
					"--mw-resting-app-height",
					`${restingHeight}px`,
				);
			}
			const covered = content.querySelector(".mw-sheet[data-open]") !== null;
			const drawerHeight =
				covered && keyboardLayout ? restingHeight : viewport.height;
			drawer.style.setProperty(
				"--mw-viewport-height",
				`${drawerHeight ?? viewport.height}px`,
			);
			drawer.style.setProperty("--mw-viewport-top", `${viewport.offsetTop}px`);
			height = viewport.height;
			keyboardOpen = open;
		},
	});
	return () => {
		stop();
		clearTimeout(settle);
		drawer.removeAttribute("data-mw-keyboard-layout");
		drawer.style.removeProperty("--mw-viewport-height");
		drawer.style.removeProperty("--mw-viewport-top");
	};
}

/**
 * A sheet from the bottom edge that is open while `open` is true. Its bar has the title in
 * the middle, a way out at the start (`leading`, or a close button) and the sheet's main
 * action at the end.
 */
export function Sheet({
	open,
	onClose,
	title,
	subtitle,
	description,
	closeLabel,
	leading,
	trailing,
	nested,
	request,
	driver,
	children,
}: {
	open: boolean;
	onClose: () => void;
	/** A number that changes each time the app asks for this sheet (see `closing`). */
	request?: number;
	title: string;
	/**
	 * A line under the title for what has scrolled out of the sheet (a large figure becoming
	 * a small one): it has its place from the start and is only shown or not, so the bar
	 * doesn't change height.
	 */
	subtitle?: { text: ReactNode; shown: boolean };
	description?: ReactNode;
	closeLabel: string;
	leading?: ReactNode;
	trailing?: ReactNode;
	/** A sheet that opens from this one: inside it, so the two stack and this one steps back. */
	nested?: ReactNode;
	driver?: "pointer";
	children: ReactNode;
}) {
	// The page is usable while a sheet flicked away still travels, so the sheet can be asked
	// for again (another row, say) before its drawer has finished closing. A drawer told to
	// open in the middle of that is left at its closed position, open in name only; so the
	// sheet then starts over with a new drawer instead.
	const closing = useRef(false);
	const [drawer, setDrawer] = useState(0);
	const seen = useRef(request);
	if (request !== seen.current) {
		seen.current = request;
		if (closing.current) {
			closing.current = false;
			setDrawer(drawer + 1);
		}
	}
	const letGo = useLetGoWhileLeaving((leaving) => {
		closing.current = leaving;
	});
	return (
		<Drawer
			key={drawer}
			{...(driver && { driver })}
			// Focus stays in the sheet, but the page behind isn't made inert: the backdrop
			// covers it while the sheet is open, and a sheet flicked away hands the page back
			// at once (`useLetGoWhileLeaving`) instead of when its scroll has come to rest.
			modal="trap-focus"
			open={open}
			onOpenChange={(next) => {
				if (next) return;
				closing.current = true;
				onClose();
			}}
			onOpenChangeComplete={() => {
				closing.current = false;
			}}
		>
			<DrawerBackdrop />
			<DrawerContent
				ref={driver === "pointer" ? bindSheetKeyboard : letGo}
				className="mw-sheet"
				initialFocus="content"
			>
				<div className="mw-grip" aria-hidden="true" />
				<header className="mw-sheet-bar">
					<div className="mw-sheet-lead">
						{leading ?? (
							<DrawerClose className="mw-round" aria-label={closeLabel}>
								<X size={18} aria-hidden="true" />
							</DrawerClose>
						)}
					</div>
					<div className="mw-sheet-head">
						<DrawerTitle>{title}</DrawerTitle>
						{subtitle && (
							<span
								className="mw-sheet-sub mw-mono"
								data-shown={subtitle.shown || undefined}
								aria-hidden={!subtitle.shown}
							>
								{subtitle.text}
							</span>
						)}
					</div>
					<div className="mw-sheet-trail">{trailing}</div>
				</header>
				<div className="mw-sheet-body">
					{description && (
						<DrawerDescription className="mw-sheet-note">
							{description}
						</DrawerDescription>
					)}
					{children}
				</div>
				{nested}
			</DrawerContent>
		</Drawer>
	);
}
