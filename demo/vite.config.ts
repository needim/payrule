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
	test: { include: ["tests/**/*.test.ts"] },
});
