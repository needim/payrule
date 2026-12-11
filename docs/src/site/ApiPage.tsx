// The API reference: every export of payrule, read from the source at build time
// (scripts/api-model.ts), grouped by the file that declares it.
import entries, { popups } from "virtual:payrule-api";
import { Fragment, type ReactNode } from "react";
import { Layout } from "./Layout";
import { apiPage } from "./pages";

// Fill a hover before twoslash.ts reads it for positioning and links. A tap
// or keyboard-generated click can be the first interaction with a name.
function preparePopup({ target }: { target: EventTarget }) {
	if (!(target instanceof Element)) return;
	const name = target.closest<HTMLElement>("[data-api-popup]");
	if (!name) return;
	const html = popups[Number(name.dataset.apiPopup)];
	if (html) {
		name.insertAdjacentHTML("afterbegin", html);
		delete name.dataset.apiPopup;
	}
}

/** Code highlighted at build time by Shiki, from the library's own source. */
function Code({ html }: { html: string }) {
	return (
		<div className="code-block" dangerouslySetInnerHTML={{ __html: html }} />
	);
}

const MODULES: Record<string, string> = {
	engine: "Engine",
	series: "Series",
	edits: "Edits to one record",
	rule: "Rules",
	rrule: "RRULE text",
	ics: "Calendar files",
	describe: "Describing a rule",
	validate: "Validation",
	business: "Business days",
	adapters: "Date adapters",
	calendar: "Calendar dates",
	errors: "Errors",
};

// "Every export": one whose source file has no section here would be left off the page
// without a word, so the build stops instead.
const untitled = entries.filter((e) => !(e.module in MODULES));
if (untitled.length > 0)
	throw new Error(
		`API page: no section for ${untitled.map((e) => `${e.name} (src/${e.module}.ts)`).join(", ")}; add the module to MODULES in ApiPage.tsx and to the order in scripts/api-model.ts`,
	);

/** TSDoc prose: paragraphs, and `code` spans as code. */
function Doc({ text }: { text: string }) {
	if (!text) return null;
	return (
		<>
			{text.split(/\n{2,}/).map((paragraph, i) => (
				<p key={i}>{inline(paragraph)}</p>
			))}
		</>
	);
}

function inline(text: string): ReactNode[] {
	return text
		.split(/(`[^`]+`)/)
		.map((part, i) =>
			part.startsWith("`") && part.endsWith("`") ? (
				<code key={i}>{part.slice(1, -1)}</code>
			) : (
				<Fragment key={i}>{part}</Fragment>
			),
		);
}

const apiHeadings = (): { id: string; text: string; depth: number }[] =>
	Object.keys(MODULES).flatMap((module) => {
		const inModule = entries.filter((e) => e.module === module);
		return inModule.length
			? [
					{ id: module, text: MODULES[module] ?? module, depth: 2 },
					...inModule.map((e) => ({ id: e.name, text: e.name, depth: 3 })),
				]
			: [];
	});

export default function ApiPage() {
	return (
		<Layout title={apiPage.title} headings={apiHeadings()}>
			<h1>API reference</h1>
			<p className="lede">
				Every export of <code>payrule</code>, generated from the source with the
				TypeScript compiler, so it says exactly what the code does.
			</p>
			{Object.entries(MODULES).map(([module, title]) => {
				const inModule = entries.filter((e) => e.module === module);
				if (!inModule.length) return null;
				return (
					<section
						key={module}
						onPointerOverCapture={preparePopup}
						onClickCapture={preparePopup}
					>
						<h2 id={module}>{title}</h2>
						{inModule.map((entry) => (
							<article key={entry.name} className="api-entry">
								<h3 id={entry.name}>
									<code>{entry.name}</code>
									<span className="api-kind">{entry.kind}</span>
								</h3>
								<Code html={entry.html} />
								<Doc text={entry.doc} />
								{entry.members.length > 0 && (
									<dl className="api-members">
										{entry.members.map((m) => (
											<div
												key={m.name}
												id={`${entry.name}.${m.name}`}
												className="api-member"
											>
												<dt>
													<Code html={m.html} />
												</dt>
												{m.doc && <dd>{inline(m.doc)}</dd>}
											</div>
										))}
									</dl>
								)}
								{entry.examples.map((example, i) => (
									<div key={i} className="api-example">
										<p className="label">
											{example.title ? inline(example.title) : "Example"}
										</p>
										<Code html={example.html} />
									</div>
								))}
							</article>
						))}
					</section>
				);
			})}
		</Layout>
	);
}
