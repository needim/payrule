import { defineConfig } from "vite-plus";

export default defineConfig({
	root: import.meta.dirname,
	// Served under the docs site: `pnpm docs:build` copies dist/ to docs/dist/demo.
	base: "/demo/",
	// The app imports "payrule" as an app would; here that is the library's source.
	resolve: {
		alias: { payrule: new URL("../src/index.ts", import.meta.url).pathname },
	},
	server: { port: 5174, strictPort: true },
	build: {
		outDir: "dist",
		emptyOutDir: true,
		// React, ui-sdk and the icons in one chunk; fine for a one-page demo.
		chunkSizeWarningLimit: 800,
		rolldownOptions: {
			// ui-sdk marks its modules "use client" for React Server Components,
			// which a client-only bundle can drop.
			onwarn(warning, warn) {
				if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
			},
		},
	},
	// Vitest keeps transformed modules in one cache for the whole workspace, keyed by their
	// content. The root and this package (like the docs) run different copies of vitest (their
	// peers differ), and an entry one wrote imports its own copy: read by the other, `describe` finds no runner
	// ("Cannot read properties of undefined (reading 'config')"), even when the root runs this
	// package's tests with `--root`. The suites are small: they run without the cache.
	test: {
		include: ["tests/**/*.test.ts"],
		fsModuleCache: false,
	},
});
