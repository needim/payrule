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
	try {
		return JSON.stringify(value) ?? typeof value;
	} catch {
		return "[unserializable value]";
	}
}
