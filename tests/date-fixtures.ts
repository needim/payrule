import fc from "fast-check";

const millisecondsPerDay = 86_400_000;
export function isoDate(
	min = "2020-01-01",
	max = "2030-12-31",
): fc.Arbitrary<string> {
	return fc
		.integer({
			min: Date.parse(min) / millisecondsPerDay,
			max: Date.parse(max) / millisecondsPerDay,
		})
		.map((day) =>
			new Date(day * millisecondsPerDay).toISOString().slice(0, 10),
		);
}
