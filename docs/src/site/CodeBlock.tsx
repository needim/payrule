import { useCopy } from "./useCopy";
import { Check, Copy } from "lucide-react";
import { type ComponentProps, useRef } from "react";

// Fill a hover before twoslash.ts reads it for positioning and links. A tap
// or keyboard-generated click can be the first interaction with a name.
export function popupHandler(popups: readonly string[] | string) {
	return ({ target }: { target: EventTarget }) => {
		if (!(target instanceof Element)) return;
		const name = target.closest<HTMLElement>("[data-api-popup]");
		if (!name) return;
		// MDX passes the block's table as a string. Leave it packed until
		// someone actually looks up a type in this block.
		if (typeof popups === "string") popups = JSON.parse(popups);
		const html = popups[Number(name.dataset.apiPopup)];
		if (html) {
			name.insertAdjacentHTML("afterbegin", html);
			delete name.dataset.apiPopup;
		}
	};
}

function codeText(pre: HTMLPreElement): string {
	const copy = pre.cloneNode(true) as HTMLPreElement;
	for (const popup of copy.querySelectorAll(".twoslash-popup-container"))
		popup.remove();
	const lines = copy.querySelectorAll(".line");
	// Lines are blocks without newlines between them (the wrapLines transformer).
	return lines.length
		? [...lines].map((line) => line.textContent ?? "").join("\n")
		: (copy.textContent ?? "");
}

interface CodeProps extends ComponentProps<"pre"> {
	"data-highlighted"?: string;
	"data-popups"?: string;
}

export function CodeBlock({
	"data-highlighted": html,
	"data-popups": popups,
	...props
}: CodeProps) {
	const preparePopup = popups ? popupHandler(popups) : undefined;
	const pre = useRef<HTMLPreElement>(null);
	const { copied, copy, label } = useCopy();
	return (
		<div className="code">
			<pre
				ref={pre}
				{...props}
				onPointerOverCapture={preparePopup}
				onClickCapture={preparePopup}
				dangerouslySetInnerHTML={
					html === undefined ? undefined : { __html: html }
				}
			/>
			<button
				type="button"
				className="code-copy"
				aria-label={label ?? "Copy code"}
				title="Copy code"
				onClick={() => {
					if (!pre.current) return;
					void copy(codeText(pre.current));
				}}
			>
				{copied ? (
					<Check size={14} aria-hidden="true" />
				) : (
					<Copy size={14} aria-hidden="true" />
				)}
			</button>
		</div>
	);
}
