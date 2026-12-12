// Shared allowlist for generated histories and replay of saved JSON.
// A failure artifact must never decide which module to import.
export const models = new Map([
	["payrule-edits", "tests/edits.tear.ts"],
	["payrule-sync", "tests/sync.tear.ts"],
	["payrule-exceptions", "tests/exceptions.tear.ts"],
	["mini-wageso", "demo/tests/wageso.tear.ts"],
	["playground", "docs/src/playground.tear.ts"],
]);
