import type { Step } from "./story";

/** Everything a link carries: the story, the calendar settings and the simulated today. */
export interface Shared {
	steps: Step[];
	selected: number;
	weekendDays: number[];
	useHolidays: boolean;
	/** The simulated today, when it isn't the real one. */
	today?: string;
}

/** Deflated JSON. `#s=` (plain JSON, from before compression) still opens. */
const PREFIX = "#z=";
const PLAIN = "#s=";

const toBase64Url = (bytes: Uint8Array) => {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

const fromBase64Url = (text: string) =>
	Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
		c.charCodeAt(0),
	);

/** Runs bytes through a (de)compression stream. */
const pipe = async (
	bytes: Uint8Array,
	stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> =>
	new Uint8Array(
		await new Response(
			new Blob([bytes as BlobPart]).stream().pipeThrough(stream),
		).arrayBuffer(),
	);

export const encodeShared = async (shared: Shared): Promise<string> =>
	PREFIX +
	toBase64Url(
		await pipe(
			new TextEncoder().encode(JSON.stringify(shared)),
			new CompressionStream("deflate-raw"),
		),
	);

/** Whether a hash is a story link, before it's decoded. */
export const isSharedLink = (hash: string): boolean =>
	hash.startsWith(PREFIX) || hash.startsWith(PLAIN);

const isDate = (v: unknown): v is string =>
	typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Reads a link's hash. Anything malformed gives null, so a broken link opens the default story. */
export async function decodeShared(hash: string): Promise<Shared | null> {
	if (!isSharedLink(hash)) return null;
	try {
		const bytes = fromBase64Url(hash.slice(PREFIX.length));
		const text = new TextDecoder().decode(
			hash.startsWith(PREFIX)
				? await pipe(bytes, new DecompressionStream("deflate-raw"))
				: bytes,
		);
		const value = JSON.parse(text);
		const ok =
			value &&
			Array.isArray(value.steps) &&
			value.steps.length > 0 &&
			value.steps.every(
				(s: Step) =>
					s && typeof s.text === "string" && typeof s.op?.type === "string",
			) &&
			Number.isInteger(value.selected) &&
			value.selected >= 0 &&
			value.selected < value.steps.length &&
			Array.isArray(value.weekendDays) &&
			value.weekendDays.every(
				(d: number) => Number.isInteger(d) && d >= 1 && d <= 7,
			) &&
			typeof value.useHolidays === "boolean" &&
			(value.today === undefined || isDate(value.today));
		return ok ? (value as Shared) : null;
	} catch {
		return null;
	}
}
