// Checks digest lines before drawing
import { hasText, isDay } from "../../shared/entry-checks.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import type { Day, Entry, Skipped } from "./types.ts";

export function entryProblems(entry: unknown) {
	if (!isJsonObject(entry)) return ["it isn't an object"];
	const problems: string[] = [];
	if (!hasText(entry.id)) problems.push("it has no id");
	if (!hasText(entry.type)) problems.push("it has no type");
	if (!hasText(entry.title)) problems.push("it has no title");
	if (entry.published !== undefined && !isDay(entry.published))
		problems.push("published isn't YYYY-MM-DD");
	const authorsAreNames =
		Array.isArray(entry.authors) &&
		entry.authors.every((name) => typeof name === "string");
	if (entry.authors !== undefined && !authorsAreNames)
		problems.push("authors isn't a list");
	if (entry.links !== undefined && !Array.isArray(entry.links))
		problems.push("links isn't a list");
	return problems;
}

export function checkDigests(lines: unknown[]): {
	lines: Day[];
	skipped: Skipped[];
} {
	const kept: Day[] = [];
	const skipped: Skipped[] = [];
	lines.forEach((line, index) => {
		if (!isJsonObject(line)) {
			skipped.push({
				id: `line ${index + 1}`,
				reason: "it isn't an object",
				count: 1,
			});
			return;
		}
		let lineName = `line ${index + 1}`;
		if (typeof line.date === "string") lineName = `line dated ${line.date}`;
		const lineProblems: string[] = [];
		if (!isDay(line.date)) lineProblems.push("its date isn't YYYY-MM-DD");
		if (!Array.isArray(line.entries))
			lineProblems.push("its entries aren't a list");
		if (lineProblems.length) {
			skipped.push({
				id: lineName,
				reason: lineProblems.join("; "),
				count: lineEntryCount(line),
			});
			return;
		}

		// Narrowed by the check above
		const date = line.date as string;
		const lineEntries = line.entries as unknown[];
		const entries: Entry[] = [];
		lineEntries.forEach((entry, position) => {
			const problems = entryProblems(entry);
			if (problems.length === 0) {
				entries.push(entry as Entry);
				return;
			}
			// Name it by position
			let name = `entry ${position + 1} of the ${lineName}`;
			if (isJsonObject(entry) && hasText(entry.id)) name = entry.id;
			skipped.push({ id: name, reason: problems.join("; "), count: 1 });
		});
		// Skip days left empty
		if (entries.length > 0) {
			kept.push({ date: date, entries: entries });
		}
	});
	return { lines: kept, skipped: skipped };
}

// Never counts as nothing
function lineEntryCount(line: Record<string, unknown>) {
	if (Array.isArray(line.entries) && line.entries.length > 0)
		return line.entries.length;
	return 1;
}
