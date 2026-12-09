import { describe, it, expect } from "vite-plus/test";
import {
	addMonthsToYearMonth,
	dayOfWeek,
	daysInMonth,
	fromEpochDay,
	isLeapYear,
	isValidCivil,
	startOfWeek,
	toEpochDay,
} from "../src/calendar";

const MS_PER_DAY = 86_400_000;

describe("epoch days", () => {
	it("matches Date.UTC for every day from 1600 to 2400", () => {
		const first = Date.UTC(1600, 0, 1) / MS_PER_DAY;
		const last = Date.UTC(2400, 11, 31) / MS_PER_DAY;
		const mismatches: number[] = [];
		for (let day = first; day <= last; day++) {
			const date = new Date(day * MS_PER_DAY);
			const civil = fromEpochDay(day);
			if (
				civil.year !== date.getUTCFullYear() ||
				civil.month !== date.getUTCMonth() + 1 ||
				civil.day !== date.getUTCDate() ||
				toEpochDay(civil.year, civil.month, civil.day) !== day ||
				dayOfWeek(day) !== (date.getUTCDay() || 7)
			) {
				mismatches.push(day);
			}
		}
		expect(mismatches).toEqual([]);
	});

	it("handles years before 1 and far in the future", () => {
		for (const day of [-1_000_000, -719_468, 0, 2_932_896]) {
			const { year, month, day: d } = fromEpochDay(day);
			expect(toEpochDay(year, month, d)).toBe(day);
		}
	});

	it("starts weeks on Monday", () => {
		const sunday = toEpochDay(2024, 5, 5);
		expect(fromEpochDay(startOfWeek(sunday))).toEqual({
			year: 2024,
			month: 4,
			day: 29,
		});
		const monday = toEpochDay(2024, 4, 29);
		expect(startOfWeek(monday)).toBe(monday);
	});
});

describe("calendar helpers", () => {
	it("knows leap years", () => {
		expect([1900, 2000, 2023, 2024, 2100].map(isLeapYear)).toEqual([
			false,
			true,
			false,
			true,
			false,
		]);
		expect(daysInMonth(2024, 2)).toBe(29);
		expect(daysInMonth(2023, 2)).toBe(28);
		expect(daysInMonth(2023, 4)).toBe(30);
		expect(
			Array.from({ length: 12 }, (_, i) => daysInMonth(2023, i + 1)),
		).toEqual([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);
	});

	it("validates civil dates", () => {
		expect(isValidCivil(2024, 2, 29)).toBe(true);
		expect(isValidCivil(2023, 2, 29)).toBe(false);
		expect(isValidCivil(2023, 13, 1)).toBe(false);
		expect(isValidCivil(2023, 1, 0)).toBe(false);
		expect(isValidCivil(2023, 1, 1.5)).toBe(false);
	});

	it("adds months across years in both directions", () => {
		expect(addMonthsToYearMonth(2024, 11, 3)).toEqual({ year: 2025, month: 2 });
		expect(addMonthsToYearMonth(2024, 1, -1)).toEqual({
			year: 2023,
			month: 12,
		});
		expect(addMonthsToYearMonth(2024, 1, 24)).toEqual({ year: 2026, month: 1 });
	});
});
