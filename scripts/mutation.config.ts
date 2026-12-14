import { defineConfig } from "vite-plus";

export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		// The sweep only needs fast library checks. Exclude tooling, builds
		// with subprocesses and the long-running generated histories.
		exclude: [
			"tests/{docs-examples,mutation-sweep,release,properties,reference,tear}.test.ts",
		],
		setupFiles: ["./scripts/mutation-seed.ts"],
		maxWorkers: 2,
	},
});
