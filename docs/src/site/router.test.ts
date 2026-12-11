import { expect, it, vi } from "vite-plus/test";
import { createNavigation } from "./router";

const immediate = (update: () => Promise<void>) => update();
const noReload = () => {
	throw new Error("Unexpected document reload");
};

it("loads the destination before capturing the old page, then scrolls after commit", async () => {
	const events: string[] = [];
	const go = createNavigation({
		load: async (path) => {
			events.push("load " + path);
			await Promise.resolve();
			events.push("loaded");
		},
		transition: (update) => {
			events.push("capture");
			return update();
		},
		show: (page) => {
			events.push("show " + page.path);
			page.committed?.();
		},
		reload: noReload,
	});
	const pending = go("/rules", () => events.push("scroll"));
	expect(events).toEqual(["load /rules"]);
	await pending;
	expect(events).toEqual([
		"load /rules",
		"loaded",
		"capture",
		"show /rules",
		"scroll",
	]);
});

it("never starts a transition for an import superseded by a newer navigation", async () => {
	const seen: string[] = [];
	const transition = vi.fn(immediate);
	const go = createNavigation({
		load: () => Promise.resolve(),
		transition,
		show: (page) => {
			seen.push(page.path);
			page.committed?.();
		},
		reload: noReload,
	});
	await Promise.all([go("/api"), go("/")]);
	expect(transition).toHaveBeenCalledTimes(1);
	expect(seen).toEqual(["/"]);
});

it("returning to the visible route releases a pending commit without scrolling it", async () => {
	const pages: { path: string; committed?: () => void }[] = [];
	const go = createNavigation({
		load: () => undefined,
		transition: immediate,
		show: (page) => pages.push(page),
		reload: noReload,
	});
	const scrolled: string[] = [];
	const pending = go("/api", () => scrolled.push("api"));
	const home = go("/", () => scrolled.push("home"));
	expect(pages.map((p) => p.path)).toEqual(["/api", "/"]);
	pages[1]?.committed?.();
	await Promise.all([home, pending]);
	expect(scrolled).toEqual(["home"]);
});

it("ignores a superseded view transition whose update starts late", async () => {
	const seen: string[] = [];
	const updates: (() => Promise<void>)[] = [];
	const go = createNavigation({
		load: () => undefined,
		transition: (update) => {
			updates.push(update);
		},
		show: (page) => {
			seen.push(page.path);
			page.committed?.();
		},
		reload: noReload,
	});
	await go("/rules");
	await go("/queries");
	await updates[1]();
	await updates[0]();
	expect(seen).toEqual(["/queries"]);
});

it("recovers from a missing chunk only for the current destination", async () => {
	const reload = vi.fn();
	const go = createNavigation({
		load: (path) =>
			path === "/api" ? Promise.reject(new Error("missing chunk")) : undefined,
		transition: immediate,
		show: (page) => page.committed?.(),
		reload,
	});
	await Promise.all([go("/api"), go("/")]);
	expect(reload).not.toHaveBeenCalled();
	await go("/api");
	expect(reload).toHaveBeenCalledTimes(1);
});
