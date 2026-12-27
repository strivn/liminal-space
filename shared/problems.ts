// Failed checks are messages
export type Check = string | false | Check[];

export function problemsIn(check: Check): string[] {
	const problems: string[] = [];
	collect(check, problems);
	return problems;
}

function collect(check: Check, problems: string[]): void {
	if (Array.isArray(check)) {
		for (const each of check) {
			collect(each, problems);
		}
	} else if (check !== false) {
		problems.push(check);
	}
}

export function isOver(value: unknown, cap: number) {
	return typeof value === "string" && value.length > cap;
}

export function overCap(name: string, value: unknown, cap: number): Check {
	return isOver(value, cap) && `${name} is over ${cap} characters`;
}
