export interface VitestRun {
	code: number | null;
	log: string;
	data: {
		success: boolean;
		numPassedTests: number;
		numFailedTests: number;
		testResults: {
			status: string;
			message: string;
			assertionResults: { status: string; fullName: string }[];
		}[];
	};
}

export interface Result {
	outcome: "killed" | "survived" | "timeout";
	passed: number;
	failed?: string;
}

// Two workers can both request bail before either reports its failed test.
// Vitest then marks unfinished files as failed, with empty or pending tests.
function interrupted({ code, data }: VitestRun): boolean {
	return (
		code === 1 &&
		data.success === false &&
		data.numFailedTests === 0 &&
		data.testResults.some(
			(file) =>
				file.status === "failed" &&
				!file.message &&
				(file.assertionResults.length === 0 ||
					file.assertionResults.some((test) => test.status === "pending")),
		)
	);
}

export type RunMode = "parallel" | "serial";

export async function evaluate(
	run: (mode: RunMode) => Promise<VitestRun | null>,
	baseline?: number,
): Promise<Result> {
	let attempt = await run("parallel");
	// Keep bail enabled. A later test may try to exhaust a mutated open series.
	if (baseline !== undefined && attempt && interrupted(attempt))
		attempt = await run("serial");
	if (!attempt) return { outcome: "timeout", passed: 0 };

	const { code, data, log } = attempt;
	const passed = data.numPassedTests;
	if (
		code === 0 &&
		data.success &&
		passed > 0 &&
		(baseline === undefined || passed === baseline)
	)
		return { outcome: "survived", passed };
	if (code === 1 && data.numFailedTests > 0) {
		const failed = data.testResults
			.flatMap((t) => t.assertionResults)
			.find((r) => r.status === "failed");
		if (failed?.fullName)
			return { outcome: "killed", failed: failed.fullName, passed };
	}
	throw new Error(
		"Inconclusive Vitest run. " +
			log +
			"\n" +
			JSON.stringify(data).slice(-1400),
	);
}
