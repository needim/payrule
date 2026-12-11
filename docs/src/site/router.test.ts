import { expect, it } from "vite-plus/test";
import { createNavigation } from "./router";

it("returning to the visible route supersedes an import in progress", async () => {
	const pages: { path: string; committed?: () => void }[] = [];
	const begin = createNavigation((page) => pages.push(page));
	const scrolled: string[] = [];
	const pending = begin("/api", () => scrolled.push("api"))();
	const home = begin("/", () => scrolled.push("home"))();
	expect(pages.map((p) => p.path)).toEqual(["/api", "/"]);
	pages[1]?.committed?.();
	await Promise.all([home, pending]);
	expect(scrolled).toEqual(["home"]);
});

it("ignores a superseded view transition whose update starts late", async () => {
	const seen: string[] = [];
	const begin = createNavigation((page) => {
		seen.push(page.path);
		page.committed?.();
	});
	const stale = begin("/rules");
	await begin("/queries")();
	await stale();
	expect(seen).toEqual(["/queries"]);
});
