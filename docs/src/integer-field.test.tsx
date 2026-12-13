import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { wholeNumber } from "./numeric-fields";
import { NumberField } from "./ui";

describe.each([
	["Interval", 1, 10_000],
	["Number of occurrences", 1, 1_000_000],
	["Grace period", 0, 3660],
	["Installments", 0, 600],
] as const)("%s", (label, min, max) => {
	it("accepts only whole digits within the inclusive bounds", () => {
		expect(wholeNumber(String(min), min, max)).toBe(min);
		expect(wholeNumber(String(max), min, max)).toBe(max);
		expect(wholeNumber("１２", min, max)).toBe(12);
		for (const text of [
			"",
			" ",
			"1.",
			"1,",
			"1.5",
			"1,5",
			"1e2",
			"-1",
			"1.000",
			"1,000",
			"1 2",
			String(min - 1),
			String(max + 1),
		])
			expect(wholeNumber(text, min, max)).toBeNull();
	});

	it("exposes the value and both limits and explains invalid text", () => {
		const render = (value: number) =>
			renderToStaticMarkup(
				<NumberField
					label={label}
					value={value}
					min={min}
					max={max}
					onValidityChange={() => {}}
					onChange={() => {}}
				/>,
			);
		const html = render(min);
		expect(html).toContain(`aria-label="${label}"`);
		expect(html).toContain(`aria-valuemin="${min}"`);
		expect(html).toContain(`aria-valuenow="${min}"`);
		expect(html).toContain(`aria-valuemax="${max}"`);
		const invalid = render(max + 1);
		expect(invalid).toContain('aria-invalid="true"');
		expect(invalid).toContain(`Enter a whole number from ${min} to ${max}.`);
	});
});
