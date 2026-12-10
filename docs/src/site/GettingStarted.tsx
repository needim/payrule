// Parts of the Getting started page (the look is in styles.css's top comment): the install
// command for each package manager, numbered steps, and one occurrence taken apart.
import { Check, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";

const MANAGERS = [
	["npm", "npm install payrule"],
	["pnpm", "pnpm add payrule"],
	["yarn", "yarn add payrule"],
	["bun", "bun add payrule"],
] as const;

/** The install command, one tab per package manager, with a copy button. */
export function Install() {
	const [picked, setPicked] = useState(0);
	const [copied, setCopied] = useState(false);
	const command = MANAGERS[picked]?.[1] ?? MANAGERS[0][1];
	return (
		<div className="install" data-pagefind-ignore>
			<div className="install-tabs" role="tablist" aria-label="Package manager">
				{MANAGERS.map(([name], i) => (
					<button
						key={name}
						type="button"
						role="tab"
						aria-selected={i === picked}
						onClick={() => setPicked(i)}
					>
						{name}
					</button>
				))}
			</div>
			<div className="install-command">
				<span className="install-prompt" aria-hidden="true">
					$
				</span>
				<code>{command}</code>
				<button
					type="button"
					className="install-copy"
					aria-label={copied ? "Copied" : `Copy "${command}"`}
					onClick={() => {
						void navigator.clipboard.writeText(command).then(() => {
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
		</div>
	);
}

/** Numbers the h2s inside it: 01, 02, … beside each title. */
export function Steps({ children }: { children: ReactNode }) {
	return <div className="guide-steps">{children}</div>;
}

/**
 * One occurrence taken apart: the date the rule gave (the key edits use), the date after moves
 * and shifts, and the due date after the payment policy. February 2026's rent: the 1st is a
 * Sunday, so with `roll: "following"` it's due on Monday the 2nd.
 */
export function Anatomy() {
	return (
		<figure className="anatomy" data-pagefind-ignore>
			<ol>
				<li>
					<span className="anatomy-field">originalDate</span>
					<span className="anatomy-date">Sun, 01 Feb 2026</span>
					<span className="anatomy-why">
						what the rule gives; edits are keyed by it
					</span>
				</li>
				<li>
					<span className="anatomy-field">date</span>
					<span className="anatomy-date">Sun, 01 Feb 2026</span>
					<span className="anatomy-why">after moves and shifts: none here</span>
				</li>
				<li data-mark="moved">
					<span className="anatomy-field">dueDate</span>
					<span className="anatomy-date">Mon, 02 Feb 2026</span>
					<span className="anatomy-why">
						after the payment policy: Sunday rolls to the next business day
					</span>
				</li>
			</ol>
		</figure>
	);
}
