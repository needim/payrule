import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vite-plus/test";
import { CountInput, parseAmount } from "../src/ui.tsx";

describe.each([
	["tr-TR", ".", ","],
	["en-GB", ",", "."],
] as const)("whole lira input in %s", (locale, group, decimal) => {
	test("never turns the next keystroke of a decimal into a payable amount", () => {
		for (const text of [
			`19${decimal}90`,
			`105${decimal}85`,
			`1${group}250${decimal}50`,
		]) {
			for (
				let length = text.indexOf(decimal) + 1;
				length <= text.length;
				length++
			)
				expect(parseAmount(text.slice(0, length), locale)).toBe(0);
		}
	});

	test("accepts digits and correctly grouped whole amounts within the limit", () => {
		expect(parseAmount(" 1000 ", locale)).toBe(1000);
		expect(parseAmount("１０００", locale)).toBe(1000);
		expect(parseAmount(`1${group}250`, locale)).toBe(1250);
		expect(parseAmount(`999${group}999${group}999`, locale)).toBe(999999999);
		for (const invalid of [
			"",
			"0",
			"000",
			"-35",
			"1e5",
			"1000000000",
			`0${group}125`,
			`12${group}34`,
			`12${group}345${group}`,
		])
			expect(parseAmount(invalid, locale)).toBe(0);
	});
});

test("the installment field accepts zero and 600, with a localized error beyond its limits", () => {
	const error = "0 ile 600 arasında bir tam sayı gir.";
	const render = (value: number) =>
		renderToStaticMarkup(
			createElement(CountInput, {
				value,
				error,
				less: "Azalt",
				more: "Artır",
				onChange: () => {},
				onValidityChange: () => {},
			}),
		);
	for (const value of [0, 1, 600]) {
		const html = render(value);
		expect(html).toContain(`aria-valuenow="${value}"`);
		expect(html).not.toContain(error);
	}
	for (const value of [-1, 1.5, 601]) {
		const html = render(value);
		expect(html).toContain(`value="${value}"`);
		expect(html).toContain('aria-invalid="true"');
		expect(html).toContain(error);
	}
});
