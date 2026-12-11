interface Version {
	core: [bigint, bigint, bigint];
	pre: string[];
}

const SEMVER =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseVersion(text: string): Version | null {
	const match = SEMVER.exec(text);
	if (!match) return null;
	const [, major, minor, patch, identifiers] = match;
	const pre = identifiers?.split(".") ?? [];
	if (pre.some((id) => /^0\d+$/.test(id))) return null;
	return { core: [BigInt(major!), BigInt(minor!), BigInt(patch!)], pre };
}

/** SemVer precedence ignores build metadata. Numeric identifiers can exceed Number precision. */
export function compareVersions(a: Version, b: Version): number {
	for (const i of [0, 1, 2] as const) {
		if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
	}
	if (!a.pre.length || !b.pre.length)
		return Number(!a.pre.length) - Number(!b.pre.length);
	for (const [i, x] of a.pre.entries()) {
		const y = b.pre[i];
		if (y === undefined) return 1;
		if (x === y) continue;
		const nx = /^\d+$/.test(x),
			ny = /^\d+$/.test(y);
		if (nx && ny) return BigInt(x) < BigInt(y) ? -1 : 1;
		if (nx !== ny) return nx ? -1 : 1;
		return x < y ? -1 : 1;
	}
	return a.pre.length - b.pre.length;
}

/** Select the greatest release in SemVer order and verify its publishing channel. */
export function previousRelease(
	tags: readonly string[],
	published: Readonly<Record<string, string>>,
): { tag: string; version: string } | null {
	let best: { tag: string; version: Version } | undefined;
	for (const tag of tags) {
		const version = parseVersion(tag.slice(1));
		if (version && (!best || compareVersions(version, best.version) > 0))
			best = { tag, version };
	}
	for (const channel of ["latest", "next"]) {
		const text = published[channel];
		if (!text) continue;
		const version = parseVersion(text);
		if (!best || !version || compareVersions(version, best.version) > 0)
			throw new Error(`npm ${channel} is ${text} with no matching release tag`);
	}
	if (!best) return null;
	const channel = best.version.pre.length ? "next" : "latest";
	const version = published[channel];
	if (!version || best.tag.split("+")[0] !== `v${version.split("+")[0]}`)
		throw new Error(
			`The release tag ${best.tag} and npm ${channel} (${version ?? "missing"}) disagree`,
		);
	return { tag: best.tag, version };
}
