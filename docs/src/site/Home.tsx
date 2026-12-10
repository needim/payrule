// The home page's parts (the look is in styles.css's top comment): a left-set hero whose second
// sentence goes grey, then sections split by a hairline, each a 22px title, a line of grey body
// and its content, and cells that share their borders on one grid. index.mdx composes the page
// from them; Layout.tsx (variant "home") frames it.
import { ArrowRight, ArrowUpRight, Check, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { PLAYGROUND_PATH } from "./pages";

/** `npm install payrule` as the hero's dashed button: a click copies it. */
function Install() {
	const command = "npm install payrule";
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			className="btn btn-dashed home-install"
			onClick={() => {
				void navigator.clipboard.writeText(command).then(() => {
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				});
			}}
			aria-label={copied ? "Copied" : `Copy "${command}"`}
		>
			<span className="home-install-prompt" aria-hidden="true">
				$
			</span>
			{command}
			{copied ? (
				<Check size={14} aria-hidden="true" />
			) : (
				<Copy size={14} aria-hidden="true" />
			)}
		</button>
	);
}

export function Hero({
	title,
	tail,
	children,
}: {
	title: ReactNode;
	/** The headline's second sentence, set in the faint grey. */
	tail?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="home-hero">
			<h1 className="display">
				{title}
				{tail && (
					<>
						{" "}
						<span className="display-tail">{tail}</span>
					</>
				)}
			</h1>
			<div className="home-lede">{children}</div>
			<div className="home-actions">
				<a className="btn btn-solid" href="/getting-started">
					Get started
				</a>
				<Install />
			</div>
			<p className="home-aside">
				Rather see it first?{" "}
				<a className="home-playground" href={PLAYGROUND_PATH}>
					<span className="shimmer">Open the playground</span>
				</a>{" "}
				· <a href="/api">API reference</a>
			</p>
		</section>
	);
}

const slug = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");

/** A band of the page: a title (its id feeds the rail's index), an intro, its content. */
export function HomeSection({
	title,
	intro,
	wide = false,
	children,
}: {
	title: string;
	intro?: ReactNode;
	/** Content as wide as the column (grids); otherwise at a reading measure. */
	wide?: boolean;
	children: ReactNode;
}) {
	return (
		<section className="home-section">
			<h2 className="section-title" id={slug(title)}>
				{title}
			</h2>
			{intro && <p className="home-section-intro">{intro}</p>}
			<div className={wide ? "home-section-body" : "home-section-body prose"}>
				{children}
			</div>
		</section>
	);
}

/** Cells that share their borders: radius outside, none inside. */
export function Grid({
	columns = 2,
	children,
}: {
	columns?: 2 | 3;
	children: ReactNode;
}) {
	return <div className={`home-grid cols-${columns}`}>{children}</div>;
}

export function Feature({
	label,
	title,
	side,
	children,
}: {
	label: string;
	title: string;
	/** In a comparison: the way that fails (× before each point) or PayRule's (✓, brighter). */
	side?: "against" | "for";
	children: ReactNode;
}) {
	return (
		<div className={side ? `home-cell is-${side}` : "home-cell"}>
			<h3>{title}</h3>
			<div className="home-cell-body">{children}</div>
			<span className="tag">{label}</span>
		</div>
	);
}

export function Card({
	href,
	title,
	children,
}: {
	href: string;
	title: string;
	children: ReactNode;
}) {
	const external = href.startsWith("http");
	const Icon = external ? ArrowUpRight : ArrowRight;
	return (
		<a className="home-cell home-card" href={href}>
			<h3>
				{title}
				<Icon size={15} aria-hidden="true" />
			</h3>
			<div className="home-cell-body">{children}</div>
		</a>
	);
}
