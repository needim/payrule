#!/usr/bin/env node
/**
 * After `vp build` (the browser bundle in dist/) and the server build (dist-server/), writes
 * every route as HTML, a 404 page, llms.txt and llms-full.txt for agents, and the Pagefind
 * search index. The result in dist/ is a static site: any host that serves files works.
 */
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readApi } from "./api-model.ts";
import { searchFiles } from "./search-index.ts";

const docs = resolve(import.meta.dirname, "..");
const dist = join(docs, "dist");
// Absolute links in llms.txt when the deploy sets the URL; root-relative otherwise.
const SITE = (process.env.SITE_URL ?? "").replace(/\/$/, "");

interface Server {
	routes(): string[];
	render(
		path: string,
	): Promise<{ html: string; title: string; description: string }>;
}
const server = (await import(
	pathToFileURL(join(docs, "dist-server/entry-server.js")).href
)) as Server;

const template = readFileSync(join(dist, "index.html"), "utf8");
const manifest = JSON.parse(
	readFileSync(join(dist, ".vite/manifest.json"), "utf8"),
) as Record<string, { file: string }>;

// Fetch only this page's module in parallel with the shared client. A missing
// chunk here would otherwise go unnoticed until the browser tries to hydrate.
function routePreload(path: string) {
	if (path === "/404") return "";
	const source =
		path === "/api"
			? "src/site/ApiPage.tsx"
			: path === "/playground"
				? "src/App.tsx"
				: `content/${path.slice(1) || "index"}.mdx`;
	const chunk = manifest[source];
	if (!chunk || !existsSync(join(dist, chunk.file)))
		throw new Error(`Missing client module for ${path}: ${source}`);
	return `<link rel="modulepreload" crossorigin href="/${chunk.file}" />`;
}
const escape = (text: string) =>
	text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

/** A page's address: absolute with SITE_URL, root-relative without (local builds, previews). */
const pageUrl = (path: string) => `${SITE}${path === "/" ? "/" : path}`;

/** Sets a meta tag's content in the template, by its name or property. */
const meta = (page: string, key: string, content: string) =>
	page.replace(
		new RegExp(`(<meta\\s+(?:name|property)="${key}"\\s+content=")[^"]*(")`),
		`$1${escape(content)}$2`,
	);

const articles = new Map<string, string>();

async function write(path: string, file: string) {
	const { html, title, description } = await server.render(path);
	if (path !== "/playground" && !html.includes("<h1"))
		throw new Error(`Missing prerendered content for ${path}`);
	const notFound = path === "/404";
	if (html && !notFound) articles.set(path, html);
	let page = template
		.replace("</head>", `${routePreload(path)}\n\t</head>`)
		.replace("<!--app-html-->", html)
		.replace(/<title>[^<]*<\/title>/, `<title>${escape(title)}</title>`);
	for (const key of ["description", "og:description", "twitter:description"])
		page = meta(page, key, description);
	for (const key of ["og:title", "twitter:title"])
		page = meta(page, key, title);
	// Crawlers want the image (and the page) at an absolute address.
	for (const key of ["og:image", "twitter:image"])
		page = meta(page, key, pageUrl("/og.png"));
	const head = notFound
		? '<meta name="robots" content="noindex" />'
		: [
				`<meta property="og:url" content="${escape(pageUrl(path))}" />`,
				SITE && `<link rel="canonical" href="${escape(pageUrl(path))}" />`,
			]
				.filter(Boolean)
				.join("\n\t\t");
	page = page
		.replace("</head>", `\t${head}\n\t</head>`)
		// The playground owns the window from the first paint, before React runs.
		.replace(
			'<html lang="en">',
			path === "/playground"
				? '<html lang="en" class="playground-page">'
				: '<html lang="en">',
		);
	const target = join(dist, file);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, page);
}

for (const path of server.routes())
	await write(
		path,
		path === "/" ? "index.html" : `${path.slice(1)}/index.html`,
	);
await write("/404", "404.html");

// --- robots.txt and sitemap.xml: every route (the playground too), absolute with SITE_URL. ---

writeFileSync(
	join(dist, "robots.txt"),
	`User-agent: *\nAllow: /\n${SITE ? `\nSitemap: ${SITE}/sitemap.xml\n` : ""}`,
);
// A sitemap needs absolute addresses: written only when the deploy sets SITE_URL.
if (SITE)
	writeFileSync(
		join(dist, "sitemap.xml"),
		`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${server
			.routes()
			.map((path) => `\t<url><loc>${escape(pageUrl(path))}</loc></url>`)
			.join("\n")}\n</urlset>\n`,
	);

// --- llms.txt: the pages as plain Markdown, for agents that use the library. -----------------

interface Doc {
	slug: string;
	title: string;
	description: string;
	markdown: string;
}

// The timings the Design page draws as bars, read from the component that holds them.
const timings = [
	...readFileSync(join(docs, "src/site/Design.tsx"), "utf8").matchAll(
		/label: "([^"]+)",\s*us: ([\d_.]+)/g,
	),
].map(([, label, us]) => {
	const value = Number((us ?? "").replace(/_/g, ""));
	return `| ${label} | ${value >= 1000 ? `~${value / 1000} ms` : `~${value} µs`} |`;
});

/** What each component of the pages says, as text: an agent reads this file, not the page. */
const COMPONENT_TEXT: Record<string, string> = {
	Install: "```bash\nnpm install payrule\n```",
	Anatomy:
		"| Field | Example | Meaning |\n| --- | --- | --- |\n| `originalDate` | Sun, 01 Feb 2026 | what the rule gives; edits are keyed by it |\n| `date` | Sun, 01 Feb 2026 | after moves and shifts: none here |\n| `dueDate` | Mon, 02 Feb 2026 | after the payment policy: Sunday rolls to the next business day |",
	SyncChecklist:
		"- **The holiday calendar: must match.** It's an input to every due date. Sync it as data, not baked into each app build, or two devices roll the same payment to different days.\n- **The PayRule version: must match.** Or versions whose release check found no moved dates.\n- **The clock: can differ.** \"Today\" never comes from PayRule. A device with a wrong clock shows the same dates; only your app's idea of overdue differs.",
	Timings: `| Operation | Time |\n| --- | --- |\n${timings.join("\n")}\n\nMedian of repeated runs, Node 26 on an Apple-silicon laptop: a rough order of magnitude. Run it with \`pnpm bench\`.`,
	OrphanedEdit:
		"Example: paid on the 15th, with March marked paid and June set to 1,250 ahead of time. From April on the schedule moves to the 26th. March is before the change, so its edit stays. 15 June is no longer a date the rule gives, so June's edit is kept but applies to nothing, and 26 June comes out at the old amount. Your app decides: carry it to 26 June (26 June pays 1,250), drop it (26 June pays 1,000), or ask the user.",
	RowsVsRule:
		"Example: a salary of 1,000 a month, with a bonus in February, a raise to 1,100 from April and June's payment moved. Stored as rows: 12 rows, more every month; the edits write 11 rows (the bonus one, the move one, the raise nine) and January 2027 doesn't exist until a job writes it. Stored with PayRule: 4 records (the rule and three edits) for any range; the same amounts are computed from them when a month is asked for, 2027 included.",
	HoverOrTap: "hover",
	ReleaseVersion: "[Current version](https://www.npmjs.com/package/payrule)",
};

/** A twoslash block as a reader can run it: its imports, then what the page shows. */
function runnable(code: string): string {
	const [hidden, shown] = code.includes("// ---cut---\n")
		? (code.split("// ---cut---\n") as [string, string])
		: ["", code];
	const visible = (shown.split("// ---cut-after---")[0] ?? shown).trimEnd();
	const imports = hidden
		.split("\n")
		.filter((line) => /^import .* from "payrule";$/.test(line))
		// What the page shows may import again: one line per import is enough.
		.filter((line) => !visible.includes(line));
	return [...imports, ...(imports.length ? [""] : []), visible].join("\n");
}

/** MDX to Markdown: code with its imports, and every component as the text it stands for. */
function toMarkdown(mdx: string): string {
	const blocks: string[] = [];
	const text = mdx
		.replace(/^export const meta = \{[\s\S]*?\n\};\n/m, "")
		// Code first, kept aside so nothing below rewrites it.
		.replace(
			/```(\w+)[^\n]*\n([\s\S]*?)```/g,
			(_, lang: string, code: string) => {
				blocks.push(`\`\`\`${lang}\n${runnable(code)}\n\`\`\``);
				return `@@code${blocks.length - 1}@@`;
			},
		)
		.replace(/^export const \w+ = [[{][\s\S]*?\n[\]}];\n/gm, "")
		.replace(/^(import|export) .*\n/gm, "")
		// A live example the reader can switch: its series as code, which the site lets them change.
		.replace(
			/<TryIt\s+series=\{(\{[^\n]*\})\}[\s\S]*?\n\/>/g,
			(_, series: string) =>
				`\`\`\`ts\n${series}\n\`\`\`\n\n(On the site, switches for its fields rerun this example live.)`,
		)
		.replace(/<Output\s[\s\S]*?\n\/>\n?/g, "")
		.replace(
			/<(?:Example|Household)\s[\s\S]*?\n\/>/g,
			"(On the site, a table of this example's occurrences, computed live.)",
		)
		.replace(/<(\w+) \/>/g, (tag, name: string) => COMPONENT_TEXT[name] ?? tag)
		.replace(/<Person name="(\w+)" \/>/g, "$1")
		.replace(/<Term [^>]*>([\s\S]*?)<\/Term>/g, "$1")
		.replace(/<strong>([\s\S]*?)<\/strong>/g, "**$1**")
		.replace(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g, "[$2]($1)")
		.replace(
			/<HomeSection title="([^"]+)"(?: intro=\{<>([^\n]*?)<\/>\})?[^\n]*>/g,
			"## $1\n\n$2",
		)
		.replace(/<Feature label="[^"]*" title="([^"]+)"[^>]*>/g, "**$1**")
		.replace(/<Card href="([^"]+)" title="([^"]+)">/g, "**[$2]($1)**")
		.replace(
			/<Hero\s+title=\{<><span[^>]*>([^<]*)<\/span>([^<]*)<\/>\}\s+tail="([^"]*)"\s*>/g,
			"$1$2 $3\n",
		)
		.replace(/<div className="lede">([\s\S]*?)<\/div>/g, "$1")
		.replace(/\{" "\}/g, " ")
		.replace(/<Callout[^>]*>\s*([\s\S]*?)\s*<\/Callout>/g, "> $1")
		.replace(
			/^\s*<\/?(?:Hero|HomeSection|Grid|Feature|Card|Steps)[^>]*>\s*$/gm,
			"",
		)
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return text.replace(
		/@@code(\d+)@@/g,
		(_, k: string) => blocks[Number(k)] ?? "",
	);
}

const content = join(docs, "content");
const pages: Doc[] = readdirSync(content)
	.filter((file) => file.endsWith(".mdx"))
	.map((file) => {
		const mdx = readFileSync(join(content, file), "utf8");
		const field = (name: string) =>
			new RegExp(`${name}:\\s*"([^"]*)"`).exec(mdx)?.[1] ?? "";
		const order = Number(/order: (\d+)/.exec(mdx)?.[1] ?? 0);
		const section = field("section");
		return {
			slug: file.replace(/\.mdx$/, ""),
			title: field("title"),
			description: field("description"),
			markdown: toMarkdown(mdx),
			rank: ["Start", "Guide", "Reference"].indexOf(section) * 100 + order,
		};
	})
	.sort((a, b) => a.rank - b.rank);

const url = (slug: string) => `${SITE}${slug === "index" ? "/" : `/${slug}`}`;
const api = readApi(resolve(docs, ".."));
const apiMarkdown = api
	.map(
		(e) =>
			`### ${e.name}\n\n\`\`\`ts\n${e.signature}\n\`\`\`\n\n${e.doc}` +
			(e.members.length
				? `\n\n${e.members.map((m) => `- \`${m.name}${m.optional ? "?" : ""}: ${m.type}\`${m.doc ? ` — ${m.doc}` : ""}`).join("\n")}`
				: "") +
			e.examples
				// An @example brings its own fence.
				.map((x) => `\n\n${x.startsWith("```") ? x : `\`\`\`ts\n${x}\n\`\`\``}`)
				.join(""),
	)
	.join("\n\n");

writeFileSync(
	join(dist, "llms.txt"),
	`# PayRule

> Recurring payment schedules as dated occurrences: iCalendar-style rules, business-day due dates, and edits keyed by date. TypeScript, no dependencies, any date type.

## Docs

${pages.map((p) => `- [${p.title}](${url(p.slug)}): ${p.description}`).join("\n")}
- [API reference](${SITE}/api): every export with its signature and documentation.

## Optional

- [Everything in one file](${SITE}/llms-full.txt): all pages and the API reference as Markdown.
- [Playground](${SITE}/playground): edit a series and see the dates and what PayRule stores.
`,
);
writeFileSync(
	join(dist, "llms-full.txt"),
	`${pages.map((p) => `# ${p.title}\n\nSource: ${url(p.slug)}\n\n${p.markdown}`).join("\n\n---\n\n")}\n\n---\n\n# API reference\n\nSource: ${SITE}/api\n\n${apiMarkdown}\n`,
);

// --- Search. ------------------------------------------------------------------------------

for (const [file, content] of await searchFiles(articles)) {
	const target = join(dist, "pagefind", file);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, content);
}
console.log(`Indexed ${articles.size} pages for search.`);
console.log(
	`Prerendered ${server.routes().length} pages, 404.html and llms.txt.`,
);
