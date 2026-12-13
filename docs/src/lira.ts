// Full-width digits from a mobile keyboard or input method have the same value.
export const decimalDigits = (text: string) =>
	text.replace(/[０-９]/g, (d) => String(d.charCodeAt(0) - 0xff10));

// Shared by the two demo apps. A decimal or an incomplete thousands group
// must survive editing as text, never as a different number of whole liras.
export function wholeLira(input: string, locale: string): number | null {
	const text = decimalDigits(input.trim().replace(/^₺\s*/, ""));
	const grouped =
		locale === "tr-TR"
			? /^[1-9]\d{0,2}(?:\.\d{3})+$/
			: /^[1-9]\d{0,2}(?:,\d{3})+$/;
	if (!/^\d+$/.test(text) && !grouped.test(text)) return null;
	const amount = Number(text.replace(/[.,]/g, ""));
	return Number.isSafeInteger(amount) ? amount : null;
}
