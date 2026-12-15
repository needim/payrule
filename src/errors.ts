/** Thrown for invalid dates, configurations and options. */
export class PayruleError extends Error {
	/** The id of the entry that failed, when the error is about one entry. */
	readonly entryId: string | number | undefined;

	constructor(message: string, options?: { entryId?: string | number }) {
		super(
			options?.entryId === undefined
				? message
				: `${message} (entry ${String(options.entryId)})`,
		);
		this.name = "PayruleError";
		this.entryId = options?.entryId;
	}
}

/** A malformed JSON object can shadow toString, even inside an array. */
export function invalidValue(value: unknown): string {
	if (typeof value === "string" || typeof value === "number")
		return String(value);
	return quotedValue(value);
}

/** Adapters and holiday providers can throw across realms or throw non-Errors. */
export function failureMessage(error: unknown): string {
	const message = (error as { message?: unknown } | null)?.message;
	return typeof message === "string" ? message : invalidValue(error);
}

/** Invalid inputs can include a cycle or BigInt that JSON cannot encode. */
export function quotedValue(value: unknown): string {
	try {
		return JSON.stringify(value) ?? typeof value;
	} catch {
		return "[unserializable value]";
	}
}
