import { holidaysOn } from "../../shared/turkish-holidays.ts";

export function holidayOn(date: string) {
	const names = holidaysOn(date);
	if (!names.length) return undefined;
	return {
		tr: names.map((h) => h.tr).join(" · "),
		en: names.map((h) => h.short ?? h.en).join(" · "),
	};
}
