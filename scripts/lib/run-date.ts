import { isDay } from "../../shared/text.ts";
import type { Fail } from "./cli.ts";
import CONSTANTS from "./constants.json" with { type: "json" };

export const MAX_DAYS_BACK = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
// en-CA writes YYYY-MM-DD
const JAKARTA_DATE = new Intl.DateTimeFormat("en-CA", {
	timeZone: CONSTANTS.timeZone,
});

export function jakartaDay(time: Date): string {
	return JAKARTA_DATE.format(time);
}

export function jakartaToday(): string {
	return process.env.LIMINAL_TODAY || jakartaDay(new Date());
}

export function daysBefore(day: string, count: number): string {
	const time = Date.parse(`${day}T00:00:00Z`) - count * DAY_MS;
	return new Date(time).toISOString().slice(0, 10);
}

export function runDateProblem(value: string, today: string): string | null {
	if (!isDay(value)) {
		return "--date must be YYYY-MM-DD";
	}
	// ISO dates sort as text
	if (value > today) {
		return "--date is after today";
	}
	if (value < daysBefore(today, MAX_DAYS_BACK)) {
		return `--date is more than ${MAX_DAYS_BACK} days before today`;
	}
	return null;
}

// Today unless --date is given
export function runDay(date: string | null, fail: Fail): string {
	const today = jakartaToday();
	if (date === null) {
		return today;
	}
	const problem = runDateProblem(date, today);
	if (problem !== null) {
		fail(problem);
	}
	return date;
}

export function takeDateOption(
	args: string[],
): { date: string | null; rest: string[] } | null {
	let date: string | null = null;
	const rest: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) {
			continue;
		}
		let value: string | undefined;
		if (arg === "--date") {
			i += 1;
			value = args[i];
		} else if (arg.startsWith("--date=")) {
			value = arg.slice("--date=".length);
		} else {
			rest.push(arg);
			continue;
		}
		if (value === undefined || value === "" || date !== null) {
			return null;
		}
		date = value;
	}
	return { date: date, rest: rest };
}
