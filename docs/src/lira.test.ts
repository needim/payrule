import { expect, it } from "vite-plus/test";
import { wholeLira } from "./lira";
import { formatMoney } from "./support";

it("preserves whole prices between the 100 and 500 lira button increments", () => {
	expect(wholeLira("４５００", "tr-TR")).toBe(4500);
	for (const amount of [0, 1, 19, 105, 325, 1250, 12345, 999999999]) {
		expect(wholeLira(String(amount), "tr-TR")).toBe(amount);
		expect(wholeLira(formatMoney(amount), "tr-TR")).toBe(amount);
	}
});

it("does not coerce fractions, blank or malformed text to a different price", () => {
	for (const text of [
		"",
		"₺",
		"-1",
		"19,90",
		"19.90",
		"123.4",
		"105,85",
		"1.250,50",
		"0.125",
		"01.123",
		"1,250.50",
		"1e3",
		"9007199254740992",
	])
		expect(wholeLira(text, "tr-TR")).toBeNull();
});
