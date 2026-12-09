import { defineConfig } from "vite-plus";

export default defineConfig({
	fmt: {
		useTabs: true,
		printWidth: 80,
		ignorePatterns: [
			"**/dist/**",
			"coverage/**",
			".claude/skills/ui-sdk/**", // installed by `skills`, pinned in skills-lock.json
			"skills-lock.json",
			// Code blocks there hide setup lines above `// ---cut---` (Twoslash); formatting
			// them as one program indents and punctuates what the page shows.
			"docs/content/**",
		],
	},
	lint: {
		ignorePatterns: ["**/dist/**", "coverage/**"],
		jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
		rules: { "vite-plus/prefer-vite-plus-imports": "error" },
		options: { typeAware: true, typeCheck: true },
	},
	test: {
		include: ["tests/**/*.test.ts"],
		coverage: {
			reporter: ["text", "html", "json"],
			include: ["src/**/*.ts"],
			exclude: ["src/index.ts"],
			// Everything: a new branch comes with a test, or with code that doesn't need one.
			thresholds: { 100: true },
		},
	},
	pack: {
		entry: ["src/index.ts"],
		format: "esm",
		platform: "neutral",
		target: "es2022",
		dts: true,
		sourcemap: true,
		publint: true,
		attw: { profile: "esm-only", level: "error" },
	},
});
