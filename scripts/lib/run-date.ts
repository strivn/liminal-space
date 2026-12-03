import CONSTANTS from "./constants.json" with { type: "json" };

export const MAX_DAYS_BACK = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
// en-CA writes YYYY-MM-DD
const JAKARTA_DATE = new Intl.DateTimeFormat("en-CA", {
	timeZone: CONSTANTS.timeZone,
});

export function jakartaToday(): string {
	return process.env.LIMINAL_TODAY || JAKARTA_DATE.format(new Date());
}

export function daysBefore(day: string, count: number): string {
	const time = Date.parse(`${day}T00:00:00Z`) - count * DAY_MS;
	return new Date(time).toISOString().slice(0, 10);
}

// Round trip catches rollover
function isRealDay(text: string) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
		return false;
	}
	const date = new Date(`${text}T00:00:00Z`);
	if (Number.isNaN(date.getTime())) {
		return false;
	}
	return date.toISOString().slice(0, 10) === text;
}

export function runDateProblem(value: string, today: string): string | null {
	if (!isRealDay(value)) {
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
