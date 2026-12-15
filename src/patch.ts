import type { CivilDate } from "./calendar";
import { PayruleError } from "./errors";

// Another window has its own Object.prototype. Recognize its built-in
// Object constructor without treating a class instance as a plain record.
function plainRecord(value: object): boolean {
	const proto: object | null = Object.getPrototypeOf(value);
	if (proto === null || proto === Object.prototype) return true;
	const ctor: unknown = Object.getOwnPropertyDescriptor(
		proto,
		"constructor",
	)?.value;
	return (
		typeof ctor === "function" &&
		ctor.prototype === proto &&
		Function.prototype.toString.call(ctor) ===
			Function.prototype.toString.call(Object)
	);
}

/**
 * Copy plain objects and arrays all the way down. Stored edits stay editable.
 * A compiled series can return its copies directly because it freezes them.
 * Other values (a `Date`, a `Map`, a class instance) are kept as they are.
 */
function copyValue<T>(value: T, freeze: boolean, ancestors?: Set<object>): T {
	if (value === null || typeof value !== "object") return value;
	if (!Array.isArray(value) && !plainRecord(value)) return value;
	const path = ancestors ?? new Set<object>();
	if (path.has(value))
		throw new PayruleError("Cannot copy a cyclic patch value");
	path.add(value);
	const child = (inner: unknown) => copyValue(inner, freeze, path);
	const copy = Array.isArray(value)
		? value.map(child)
		: Object.fromEntries(
				Object.entries(value).map(([key, inner]) => [key, child(inner)]),
			);
	path.delete(value);
	return (freeze ? Object.freeze(copy) : copy) as T;
}

const fieldsOf = (patch: unknown) =>
	Object.entries(patch ?? {}).filter(([, value]) => value !== undefined);

/** Capture the fields supplied by the edit before the caller reuses its draft. */
export function storedPatch(patch: unknown): Record<string, unknown> {
	return Object.fromEntries(
		fieldsOf(patch).map(([key, value]) => [key, copyValue(value, false)]),
	);
}

export function patchKeys(patch: unknown): string[] {
	return fieldsOf(patch).map(([key]) => key);
}

/** A single string would otherwise remove one field per character. */
export function checkPatchKeys(
	keys: readonly string[] | null | undefined,
	field: "unset" | "carry",
): void {
	if (keys == null) return;
	// Array iteration visits empty slots, just like the loop deleting fields.
	if (!Array.isArray(keys) || [...keys].some((key) => typeof key !== "string"))
		throw new PayruleError(`${field} must be an array of field names`);
}

/** Copies the set fields of `patch` over `base`; `undefined` means "not set". */
export function mergePatch<P>(
	base: P | undefined,
	patch: P | null | undefined,
): P | undefined {
	if (patch == null) return base;
	// Object spread creates own data properties even for "__proto__".
	return { ...base, ...Object.fromEntries(fieldsOf(patch)) } as P;
}

/** Only a patch with at least one defined field contributes data to an occurrence. */
export function compiledPatch<P>(
	previous: P | undefined,
	patch: P | null | undefined,
): P | undefined {
	if (patch == null) return previous;
	const fields = fieldsOf(patch);
	if (!fields.length) return previous;
	const copied = Object.fromEntries(
		fields.map(([key, value]) => [key, copyValue(value, true)]),
	);
	return Object.freeze(
		previous === undefined ? copied : { ...previous, ...copied },
	) as P;
}

/**
 * A value as text, to compare: the same whatever order an object's fields were written in, and
 * different for different values of different types. Every value is tagged with its type, so
 * `100n`, `100`, `"100"` and `{ bigint: "100" }` are four values; a string is quoted, so no
 * string reads as anything else. A field set to `undefined` is no field, as in a patch.
 */
function canonical(value: unknown, ancestors = new Set<object>()): string {
	if (value === undefined) return "u";
	if (value === null) return "n";
	switch (typeof value) {
		case "string":
			return `s${JSON.stringify(value)}`;
		case "bigint":
			return `i${value.toString()}`;
		case "object":
			break;
		case "function":
		case "symbol":
			throw new PayruleError(`Cannot compare a ${typeof value} patch value`);
		default:
			// Numbers (with -0 and NaN as themselves) and booleans.
			return `${typeof value}${Object.is(value, -0) ? "-0" : String(value as number | boolean)}`;
	}
	const tag = Object.prototype.toString.call(value);
	// A tag can be supplied by a user class. The built-in methods check
	// the actual Date and Map slots, including across realms.
	let rows: IterableIterator<[unknown, unknown]> | undefined;
	try {
		if (value instanceof Date || tag === "[object Date]")
			return `t${Date.prototype.getTime.call(value)}`;
		if (tag === "[object Temporal.PlainDate]") {
			// A custom toJSON can hide the day. Compare the ISO date and
			// preserve the calendar that identifies the original PlainDate.
			const date = value as {
				calendarId: string;
				withCalendar(calendar: string): CivilDate;
			};
			const { year, month, day } = date.withCalendar("iso8601");
			return `p${JSON.stringify([year, month, day, date.calendarId])}`;
		}
		if (value instanceof Map || tag === "[object Map]")
			rows = Map.prototype.entries.call(value);
	} catch {
		throw new PayruleError(`Cannot compare a patch value of type ${tag}`);
	}
	if (ancestors.has(value))
		throw new PayruleError("Cannot compare a cyclic patch value");
	ancestors.add(value);
	const inner = (v: unknown) => canonical(v, ancestors);
	let result: string;
	if (Array.isArray(value)) result = `[${Array.from(value, inner).join(",")}]`;
	else if (rows) {
		const entries = Array.from(rows, ([k, v]) =>
			JSON.stringify([inner(k), inner(v)]),
		);
		result = `m[${entries.sort().join(",")}]`;
	} else {
		if (!plainRecord(value))
			throw new PayruleError(`Cannot compare a patch value of type ${tag}`);
		const fields = fieldsOf(value)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([key, v]) => `${JSON.stringify(key)}:${inner(v)}`);
		result = `{${fields.join(",")}}`;
	}
	ancestors.delete(value);
	return result;
}

export function sameValue(a: unknown, b: unknown): boolean {
	return canonical(a) === canonical(b);
}
