#!/usr/bin/env node
/**
 * After `vp build` (the browser bundle in dist/) and the server build (dist-server/), writes
 * every route as HTML, a 404 page, llms.txt and llms-full.txt for agents, and the Pagefind
 * search index. The result in dist/ is a static site: any host that serves files works.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readApi } from "./api-model.ts";

const docs = resolve(import.meta.dirname, "..");
const dist = join(docs, "dist");
// Absolute links in llms.txt when the deploy sets the URL; root-relative otherwise.
const SITE = (process.env.SITE_URL ?? "").replace(/\/$/, "");

interface Server {
	routes(): string[];
	render(path: string): { html: string; title: string; description: string };
}
const server = (await import(
	pathToFileURL(join(docs, "dist-server/entry-server.js")).href
)) as Server;

const template = readFileSync(join(dist, "index.html"), "utf8");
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

function write(path: string, file: string) {
	const { html, title, description } = server.render(path);
	const notFound = path === "/404";
	let page = template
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
	write(path, path === "/" ? "index.html" : `${path.slice(1)}/index.html`);
write("/404", "404.html");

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

/** MDX to Markdown: no imports or exports, and live examples as their series. */
function toMarkdown(mdx: string): string {
	return mdx
		.replace(/^export const meta = \{[\s\S]*?\n\};\n/m, "")
		.replace(/^(import|export) .*\n/gm, "")
		.replace(
			/<Example\s+series=\{([\s\S]*?)\}\s*(?:[\w]+=\{?[^/>]*\}?\s*)*\/>/g,
			(_, series: string) =>
				`Occurrences of this series (computed live on the site):\n\n\`\`\`ts\n${series.trim()}\n\`\`\``,
		)
		.replace(/<Callout[^>]*>\s*([\s\S]*?)\s*<\/Callout>/g, "> $1")
		.trim();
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
			e.examples.map((x) => `\n\n\`\`\`ts\n${x}\n\`\`\``).join(""),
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

// Twoslash popups hold every hovered name's type and docs: indexed, they'd make the text of
// every page with a code block match every API term.
execFileSync(
	join(docs, "node_modules/.bin/pagefind"),
	["--site", dist, "--exclude-selectors", ".twoslash-popup-container"],
	{
		stdio: "inherit",
	},
);
console.log(
	`Prerendered ${server.routes().length} pages, 404.html and llms.txt.`,
);
