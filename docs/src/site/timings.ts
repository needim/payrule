export const TIMINGS = [
	{ label: "Compile a simple series", us: 0.5 },
	{ label: "One month of a monthly series started in 1990", us: 1.2 },
	{ label: "The same month in the year 2500", us: 1.2 },
	{ label: "next() from a date in 2026", us: 1.1 },
	{ label: "One payment among 10,000 changes", us: 0.3 },
	{ label: "One day after 10,000 changes", us: 0.5 },
	{ label: "Neighbours of 2,000 orphans among 2,000 changes", us: 1_100 },
	{ label: "A schedule diff after 100 shared years", us: 332.1 },
	{ label: "Next five from 100 daily schedules", us: 74 },
	{ label: "Invoices due in March with 90 business days of grace", us: 18.2 },
	{ label: "One month of a daily series started in 1990", us: 2.9 },
	{ label: "Compile a series with 432 exceptions and 35 changes", us: 173 },
	{ label: "One month of that series", us: 1.3 },
	{ label: "One month of 10,000 compiled series, merged", us: 12_500 },
	{ label: "The same, compiling all 10,000 in the call", us: 35_800 },
	{ label: "A whole year of 10,000 series (120,000 occurrences)", us: 103_700 },
];

export const writtenTime = (us: number) =>
	us >= 1000 ? `~${us / 1000} ms` : `~${us} µs`;
