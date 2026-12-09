// A highlighted code block from MDX (`pre` in the components map), with a copy button. The
// copied text is the code alone: Twoslash popups inside it are left out.
import { Check, Copy } from "lucide-react";
import {
	type ComponentProps,
	createContext,
	useContext,
	useRef,
	useState,
} from "react";

// A Twoslash popup with a multi-line type holds a <pre> of its own; MDX maps that one here
// too, and it stays a plain <pre>.
const Nested = createContext(false);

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

export function CodeBlock(props: ComponentProps<"pre">) {
	const nested = useContext(Nested);
	if (nested) return <pre {...props} />;
	return <TopCodeBlock {...props} />;
}

function TopCodeBlock(props: ComponentProps<"pre">) {
	const pre = useRef<HTMLPreElement>(null);
	const [copied, setCopied] = useState(false);
	return (
		<div className="code">
			<Nested.Provider value>
				<pre ref={pre} {...props} />
			</Nested.Provider>
			<button
				type="button"
				className="code-copy"
				aria-label={copied ? "Copied" : "Copy code"}
				title="Copy code"
				onClick={() => {
					if (!pre.current) return;
					void navigator.clipboard.writeText(codeText(pre.current)).then(() => {
						setCopied(true);
						setTimeout(() => setCopied(false), 1500);
					});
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
