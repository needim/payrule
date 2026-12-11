// The API reference, generated at build time by the payrule-api plugin in vite.config.ts.
declare module "virtual:payrule-api" {
	const entries: import("../../scripts/api-model.ts").HighlightedEntry[];
	export const popups: readonly string[];
	export default entries;
}

// Each export's name with the names of its members (empty for all but interfaces).
declare module "virtual:payrule-api-names" {
	const names: Record<string, string[]>;
	export default names;
}
