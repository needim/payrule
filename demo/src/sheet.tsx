import { bindViewport } from "@ui-sdk/core";
import {
	Drawer,
	DrawerBackdrop,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerTitle,
} from "@ui-sdk/react/drawer";
import { X } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";
import {
	AlertDialogBackdrop,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { useApp } from "./context.ts";

// Native scroll settles after a flick. Let touches pass through the departing sheet
// so the next scroll moves the list. Closing the drawer mid-flight would make it jump.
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
	request?: number;
	title: string;
	// Reserve the subtitle height so scrolling the amount out of view never resizes the bar.
	subtitle?: { text: ReactNode; shown: boolean };
	description?: ReactNode;
	closeLabel: string;
	leading?: ReactNode;
	trailing?: ReactNode;
	nested?: ReactNode;
	driver?: "pointer";
	children: ReactNode;
}) {
	// Reopening a drawer during its closing scroll can leave it stuck offscreen.
	// A fresh drawer handles a new request while the old one is closing.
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
			// The backdrop shields the page until the closing swipe releases it.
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

export function Confirmation({
	title,
	text,
	confirm,
	danger,
	onConfirm,
}: {
	title: string;
	text: string;
	confirm: string;
	danger?: boolean;
	onConfirm: () => void;
}) {
	const { f } = useApp();
	return (
		<>
			<AlertDialogBackdrop />
			<AlertDialogContent>
				<AlertDialogTitle>{title}</AlertDialogTitle>
				<AlertDialogDescription>{text}</AlertDialogDescription>
				<div className="mw-dialog-actions">
					<AlertDialogClose>{f.t.dismiss}</AlertDialogClose>
					<AlertDialogClose
						value="confirm"
						data-danger={danger || undefined}
						data-agent-confirm={`${title} ${text}`}
						action={onConfirm}
					>
						{confirm}
					</AlertDialogClose>
				</div>
			</AlertDialogContent>
		</>
	);
}
