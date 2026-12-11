// Twoslash popups are positioned by CSS under the name they describe, so one near the right
// edge of the screen would run off it. Before a popup shows, this shifts it left just enough
// to stay inside, and lifts it above the name when there's no room below.
//
// A name that is one of payrule's exports, or a member of one, also links to the API
// reference: clicking `DateAdapter` opens /api#DateAdapter, clicking `freq` /api#Rule.freq.
import names from "virtual:payrule-api-names";
import { API_PATH } from "./pages";

const MARGIN = 16;

/**
 * Where a name in a code block is documented, or undefined. The popup says what the name is:
 * `interface DateAdapter<D>` for an export, `Rule<string>.freq: …` or
 * `CompiledSeries<…>.between(…)` for a member, `const rent: …` for a local (no link).
 */
function referenceOf(target: Element): string | undefined {
	const name = target.lastChild?.textContent?.trim() ?? "";
	const info =
		target.querySelector(
			":scope > .twoslash-popup-container .twoslash-popup-code",
		)?.textContent ?? "";
	const owner = new RegExp(
		`^(?:\\(\\w+\\) )?(\\w+)(?:<[^\\n]*?>)?\\.${name}\\b`,
	).exec(info)?.[1];
	if (owner && names[owner]?.includes(name))
		return `${API_PATH}#${owner}.${name}`;
	// The export itself: its declaration, or an import or use of it.
	const declared = new RegExp(
		`^(?:\\(\\w+\\) )?(?:function|interface|type|class|const|import) ${name}\\b|^\\(alias\\)`,
	).test(info);
	if (name in names && declared) return `${API_PATH}#${name}`;
	return undefined;
}

const links = new WeakMap<Element, string | null>();
function linkOf(target: Element): string | undefined {
	// A pointer can arrive before React takes over a prerendered API page.
	// Don't cache a missing link while its popup is still waiting to be filled.
	if (target.hasAttribute("data-api-popup")) return;
	let link = links.get(target);
	if (link === undefined) {
		link = referenceOf(target) ?? null;
		links.set(target, link);
		if (link) target.classList.add("twoslash-link");
	}
	return link ?? undefined;
}

function place(target: Element) {
	const popup = target.querySelector<HTMLElement>(
		":scope > .twoslash-popup-container",
	);
	if (!popup) return;
	popup.style.translate = "";
	popup.classList.remove("is-above");
	const name = target.getBoundingClientRect();
	let rect = popup.getBoundingClientRect();
	// Below the name unless it would run off the bottom and there's room above.
	if (
		rect.bottom > window.innerHeight - MARGIN &&
		name.top - rect.height - MARGIN >
			(document.querySelector(".site-bar")?.getBoundingClientRect().bottom ??
				0) // not under the bar
	) {
		popup.classList.add("is-above");
		rect = popup.getBoundingClientRect();
	}
	const right = window.innerWidth - MARGIN;
	const dx =
		rect.right > right ? Math.max(right - rect.right, MARGIN - rect.left) : 0;
	if (dx) popup.style.translate = `${dx}px 0`;
	const arrow = popup.querySelector<HTMLElement>(".twoslash-popup-arrow");
	if (arrow)
		arrow.style.visibility =
			dx || popup.classList.contains("is-above") ? "hidden" : "";
}

export function placeTwoslashPopups(): () => void {
	const onOver = (event: PointerEvent) => {
		const target = (event.target as Element | null)?.closest?.(
			".twoslash-hover, .twoslash-error-hover",
		);
		if (!target) return;
		linkOf(target);
		// After the :hover style applies, so the popup has a size to measure.
		requestAnimationFrame(() => place(target));
	};
	// A click on a linked name follows it like a link: the router takes a same-origin <a>,
	// a modifier key opens a new tab. A click inside the popup, or one that ends a text
	// selection, stays put.
	const onClick = (event: MouseEvent) => {
		const el = event.target as Element | null;
		if (el?.closest?.(".twoslash-popup-container")) return;
		const target = el?.closest?.(".twoslash-hover");
		const href = target && linkOf(target);
		if (!href || event.button !== 0 || String(window.getSelection() ?? ""))
			return;
		event.preventDefault();
		if (event.metaKey || event.ctrlKey) {
			window.open(href, "_blank", "noopener");
			return;
		}
		const a = document.createElement("a");
		a.href = href;
		a.hidden = true;
		document.body.append(a);
		a.click();
		a.remove();
	};
	document.addEventListener("pointerover", onOver);
	document.addEventListener("click", onClick);
	return () => {
		document.removeEventListener("pointerover", onOver);
		document.removeEventListener("click", onClick);
	};
}
