// The reference has hundreds of hovers, often for the very same type. Keep their
// highlighted HTML once per distinct popup, outside the prerendered code blocks.
import { hastToHtml, type ShikiTransformer } from "shiki";

type Element = Parameters<NonNullable<ShikiTransformer["code"]>>[0];

// These classes use the same Shiki theme variables in site.css. Leave tokens
// with additional styles (italics, etc.) alone.
const colors = new Map([
	["color:var(--shiki-token-constant)", "sh-constant"],
	["color:var(--shiki-token-string-expression)", "sh-string"],
	["color:var(--shiki-token-comment)", "sh-comment"],
	["color:var(--shiki-token-keyword)", "sh-keyword"],
	["color:var(--shiki-token-function)", "sh-function"],
	["color:var(--shiki-token-punctuation)", "sh-punctuation"],
]);

export function codeHighlight() {
	const popups = new Map<string, number>();
	function compact(node: Element) {
		node.children = node.children.flatMap((child) => {
			if (child.type !== "element") return [child];
			compact(child);
			const props = child.properties;
			if (
				child.tagName !== "span" ||
				typeof props.style !== "string" ||
				Object.keys(props).length !== 1
			)
				return [child];
			// Plain foreground text inherits its colour from the code block or
			// popup. Dropping the wrapper also removes it from the browser DOM.
			if (props.style === "color:var(--shiki-foreground)")
				return child.children;
			const color = colors.get(props.style);
			if (color) {
				delete props.style;
				props.class = color;
			}
			return [child];
		});
		// Only ordinary hovers. Persistent queries and diagnostics stay inline.
		if (node.properties.class !== "twoslash-hover") return;
		const popup = node.children[0];
		if (
			popup?.type !== "element" ||
			popup.properties.class !== "twoslash-popup-container"
		)
			return;
		const html = hastToHtml(popup);
		if (!popups.has(html)) popups.set(html, popups.size);
		node.properties["data-api-popup"] = popups.get(html);
		node.children.shift();
	}
	const transformer: ShikiTransformer = {
		name: "payrule:highlight",
		code: compact,
	};
	return { transformer, popups, compact };
}

// MDX normally turns every token, including all the hidden type annotations,
// into a React element. Keep the highlighted code as static, escaped Shiki HTML.
// Each block carries only its own popup table, consumed by CodeBlock.
export const docsHighlight: ShikiTransformer = {
	name: "payrule:docs-highlight",
	pre(node) {
		const { compact, popups } = codeHighlight();
		compact(node);
		node.properties["data-highlighted"] = hastToHtml(node.children);
		if (popups.size)
			node.properties["data-popups"] = JSON.stringify([...popups.keys()]);
		node.children = [];
	},
};
