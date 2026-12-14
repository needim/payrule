/** The MDX series prop used in the executable examples and their plain-text versions. */
export function seriesLiteral(tag: string): string | undefined {
	return /\bseries=\{(\{[\s\S]*?\})\}(?=\s+[\w-]+=|\s*$)/.exec(tag)?.[1];
}
