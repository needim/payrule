import { defineConfig } from "cf/config";

// The docs site is static: `pnpm build` writes it to dist/ (scripts/prerender.ts), and
// `cf deploy ./dist` uploads that folder as an assets-only Worker with these settings.
export default defineConfig({
	worker: {
		name: "payrule-docs",
		compatibilityDate: "2026-12-09",
		// The docs' address (the ned.im zone is on the same account); DOCS_URL in the repository's
		// variables matches it, for absolute links, canonical URLs and the sitemap.
		domains: ["payrule.ned.im"],
		// A Worker with a domain has no workers.dev address by default, and so no address for a
		// pull request's Preview either (.github/workflows/docs.yml). This gives Previews theirs;
		// production stays on the domain only.
		previewUrls: true,
		assets: {
			// /rules serves rules/index.html; /rules/ redirects to /rules, the address the router,
			// canonical links and the sitemap use. ("auto-trailing-slash" did the opposite for a
			// folder's index.html: /rules redirected to /rules/.)
			htmlHandling: "drop-trailing-slash",
			// Unknown paths get dist/404.html with a 404 status.
			notFoundHandling: "404-page",
		},
	},
});
