import { existsSync, readFileSync } from "node:fs";
import { cleanEntry } from "../../shared/clean-text.ts";
import {
	type DigestLine,
	jsonErrorPosition,
	readLines,
} from "../../shared/digest-lines.ts";
import {
	ADDED_TYPES,
	entryProblems,
	SCHEMA_KEYS,
} from "../../shared/entry-checks.ts";
import {
	errorCode,
	isJsonObject,
	type JsonObject,
} from "../../shared/narrow.ts";
import {
	hasControlCharacter,
	hasText,
	isDay,
	linkLabel,
	normalizeUrl,
} from "../../shared/text.ts";
import { type Fail, failer } from "../lib/cli.ts";
import {
	daysBefore,
	jakartaToday,
	MAX_DAYS_BACK,
	runDateProblem,
	takeDateOption,
} from "../lib/run-date.ts";
import { appendDigestLine, readDigestsText } from "./digests-file.ts";

const fail: Fail = failer("digests.ts");

const USAGE =
	"usage: node scripts/digests/digests.ts status [--date YYYY-MM-DD] <digests file> | " +
	"add [--date YYYY-MM-DD] <digests file> <items file> | check <digests file>";

type CheckResult = {
	lines: number;
	entries: number;
	problems: string[];
};

function stopAtUnloadedLine(lines: DigestLine[], file: string) {
	for (const line of lines) {
		if (line.problem !== undefined) {
			fail(`line ${line.number} of ${file} ${line.problem}`);
		}
	}
}

function digestsTextOrFail(file: string) {
	try {
		return readDigestsText(file);
	} catch (error) {
		fail(`can't read ${file} (${errorCode(error)})`);
	}
}

// "1, 3 and 5"
function listed(numbers: number[]) {
	if (numbers.length === 1) {
		return String(numbers[0]);
	}
	const allButLast = numbers.slice(0, -1).join(", ");
	return `${allButLast} and ${numbers[numbers.length - 1]}`;
}

export function checkText(text: string): CheckResult {
	const problems = [];
	const idLines = new Map<string, number[]>();
	let lineCount = 0;
	let entryCount = 0;
	for (const line of readLines(text)) {
		lineCount += 1;
		const at = `line ${line.number}`;
		if (line.problem !== undefined) {
			problems.push(`${at}: ${line.problem}`);
			continue;
		}
		const digest = line.digest;
		if (!isJsonObject(digest) || !isDay(digest.date)) {
			problems.push(`${at}: date must be YYYY-MM-DD`);
		}
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) {
			problems.push(`${at}: entries must be a list`);
			continue;
		}
		for (let k = 0; k < digest.entries.length; k++) {
			entryCount += 1;
			const entry: unknown = digest.entries[k];
			if (!isJsonObject(entry)) {
				problems.push(`${at}: entry ${k + 1} is not an object`);
				continue;
			}
			// Label by id, else position
			let label = `entry ${k + 1}`;
			if (hasText(entry.id)) {
				if (!hasControlCharacter(entry.id)) {
					label = entry.id;
				}
				const numbers = idLines.get(entry.id) || [];
				numbers.push(line.number);
				idLines.set(entry.id, numbers);
			}
			for (const problem of entryProblems(entry, "check")) {
				problems.push(`${at}: ${label}: ${problem}`);
			}
		}
	}

	for (const [id, numbers] of idLines) {
		const distinct = Array.from(new Set(numbers));
		if (distinct.length > 1) {
			problems.push(`id ${id} is on lines ${listed(distinct)}`);
		} else if (numbers.length > 1) {
			problems.push(`id ${id} is on line ${distinct[0]} more than once`);
		}
	}
	return { lines: lineCount, entries: entryCount, problems: problems };
}

function newestFirst(a: { date: string }, b: { date: string }) {
	if (a.date > b.date) {
		return -1;
	}
	if (a.date < b.date) {
		return 1;
	}
	return 0;
}

export function missingDays(text: string, today: string): string[] {
	const dated = new Set<string>();
	for (const line of readLines(text)) {
		if (
			!isJsonObject(line.digest) ||
			typeof line.digest.date !== "string" ||
			!Array.isArray(line.digest.entries)
		) {
			continue;
		}
		// Only scout papers mark runs
		const entries: unknown[] = line.digest.entries;
		if (
			entries.some(
				(entry) =>
					isJsonObject(entry) &&
					entry.type === "paper" &&
					entry.ad_hoc !== true,
			)
		) {
			dated.add(line.digest.date);
		}
	}
	const missing: string[] = [];
	for (let back = MAX_DAYS_BACK; back >= 1; back--) {
		const day = daysBefore(today, back);
		if (!dated.has(day)) {
			missing.push(day);
		}
	}
	return missing;
}

export function statusText(
	text: string,
	today: string,
	date: string | null,
): string {
	let day = today;
	let header = `today: ${today} (Asia/Jakarta)`;
	if (date !== null) {
		day = date;
		header = `today: ${date} (Asia/Jakarta, set by --date)`;
	}
	let missing = "none";
	const missingList = missingDays(text, today);
	if (missingList.length > 0) {
		missing = missingList.join(", ");
	}
	const output = [
		header,
		`days without papers in the last ${MAX_DAYS_BACK}: ${missing}`,
		...dayLines(text, day),
	];
	return `${output.join("\n")}\n`;
}

function dayLines(text: string, today: string) {
	const weekStart = daysBefore(today, 6);
	let papersToday = 0;
	let surpriseToday = false;
	let othersToday = 0;
	const recent: { date: string; entry: JsonObject }[] = [];
	for (const line of readLines(text)) {
		if (
			line.problem !== undefined ||
			!isJsonObject(line.digest) ||
			!Array.isArray(line.digest.entries)
		) {
			continue;
		}
		const date = line.digest.date;
		if (typeof date !== "string") {
			continue;
		}
		// Entries are still unchecked
		const entries: unknown[] = line.digest.entries;
		for (const entry of entries) {
			if (!isJsonObject(entry)) {
				continue;
			}
			if (date === today && entry.type === "paper") {
				// Only scout topic papers count
				if (entry.pick === "surprise") {
					surpriseToday = true;
				} else if (entry.ad_hoc !== true) {
					papersToday += 1;
				}
			}
			if (ADDED_TYPES.includes(entry.type)) {
				if (date === today) {
					othersToday += 1;
				}
				if (date >= weekStart) {
					recent.push({ date: date, entry: entry });
				}
			}
		}
	}
	// Stable sort keeps file order
	recent.sort(newestFirst);

	let surprise = "no";
	if (surpriseToday) {
		surprise = "yes";
	}
	const output = [
		`papers today: ${papersToday}`,
		`surprise today: ${surprise}`,
		`news, articles and reports today: ${othersToday}`,
	];
	if (recent.length === 0) {
		output.push("news, articles and reports from the last 7 days: none");
	} else {
		output.push("news, articles and reports from the last 7 days:");
		for (const item of recent) {
			output.push(
				`${item.date} ${item.entry.type} ${item.entry.id} ${item.entry.title}`,
			);
		}
	}
	return output;
}

function status(file: string, date: string | null) {
	const text = digestsTextOrFail(file);
	stopAtUnloadedLine(readLines(text), file);
	process.stdout.write(statusText(text, jakartaToday(), date));
}

function readItems(itemsFile: string): unknown[] {
	if (!existsSync(itemsFile)) {
		fail(`the items file ${itemsFile} doesn't exist`);
	}
	let content: string;
	try {
		content = readFileSync(itemsFile, "utf8");
	} catch (error) {
		fail(`the items file ${itemsFile} can't be read (${errorCode(error)})`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch (error) {
		// Never quote the parser's message
		const position = jsonErrorPosition(error);
		if (position === null) {
			fail(`the items file ${itemsFile} is not JSON`);
		} else {
			fail(
				`the items file ${itemsFile} is not JSON (at line ${position.line}, column ${position.column})`,
			);
		}
	}
	let items: unknown[];
	if (Array.isArray(parsed)) {
		items = parsed;
	} else {
		items = [parsed];
	}
	if (items.length === 0) {
		fail(`the items file ${itemsFile} holds no entries`);
	}
	return items;
}

function orderedEntry(item: JsonObject, adHoc: boolean) {
	const entry: JsonObject = { id: item.id || `url:${item.url}` };
	for (const key of SCHEMA_KEYS) {
		if (key !== "id" && item[key] !== undefined) {
			entry[key] = item[key];
		}
	}
	if (adHoc) {
		entry.ad_hoc = true;
	}
	return entry;
}

function add(file: string, itemsFile: string, day: string, adHoc: boolean) {
	const text = digestsTextOrFail(file);
	const lines = readLines(text);
	stopAtUnloadedLine(lines, file);
	const items = readItems(itemsFile);

	const known = new Set<string>();
	for (const line of lines) {
		if (!isJsonObject(line.digest) || !Array.isArray(line.digest.entries)) {
			continue;
		}
		// Entries are still unchecked
		const entries: unknown[] = line.digest.entries;
		for (const entry of entries) {
			if (isJsonObject(entry) && typeof entry.url === "string") {
				known.add(normalizeUrl(entry.url));
			}
		}
	}

	const accepted: JsonObject[] = [];
	const addedNow = new Set<string>();
	let refused = false;
	for (let k = 0; k < items.length; k++) {
		const item = cleanEntry(items[k]);
		const problems = entryProblems(item, "add");
		if (problems.length > 0) {
			console.error(
				`digests.ts: refused ${linkLabel(item, `entry ${k + 1}`)}: ${problems.join("; ")}`,
			);
			refused = true;
			continue;
		}
		// entryProblems already validated the item
		const valid = item as JsonObject & { url: string };
		if (!adHoc && valid.ad_hoc !== undefined) {
			console.error(
				`digests.ts: refused ${linkLabel(item, `entry ${k + 1}`)}: "ad_hoc" is set by add --ad-hoc, not by an item`,
			);
			refused = true;
			continue;
		}
		const url = normalizeUrl(valid.url);
		if (known.has(url)) {
			console.error(`digests.ts: already in ${file}, skipped: ${valid.url}`);
			continue;
		}
		if (addedNow.has(url)) {
			console.error(
				`digests.ts: already added in this call, skipped: ${valid.url}`,
			);
			continue;
		}
		addedNow.add(url);
		accepted.push(orderedEntry(valid, adHoc));
	}
	if (accepted.length === 0) {
		fail("nothing added");
	}

	try {
		appendDigestLine(file, day, accepted);
	} catch (error) {
		fail(`can't append to ${file} (${errorCode(error)})`);
	}
	for (const entry of accepted) {
		console.log(`added ${entry.id} ${entry.title}`);
	}

	// exitCode lets output finish
	if (refused) {
		process.exitCode = 1;
	}
}

function check(file: string) {
	if (!existsSync(file)) {
		fail(`${file} doesn't exist`);
	}
	const result = checkText(digestsTextOrFail(file));
	if (result.problems.length > 0) {
		for (const problem of result.problems) {
			console.error(`digests.ts: ${problem}`);
		}
		process.exitCode = 1;
		return;
	}
	console.log(`ok: ${result.lines} lines, ${result.entries} entries`);
}

function usage(): never {
	console.error(USAGE);
	process.exit(1);
}

function main(args: string[]) {
	const parsed = takeDateOption(args);
	if (parsed === null) {
		usage();
	}
	const date = parsed.date;
	const rest = parsed.rest.filter((arg) => arg !== "--ad-hoc");
	const adHocCount = parsed.rest.length - rest.length;
	const command = rest[0];
	const length = rest.length;
	// Undefined checks narrow for TypeScript
	const file = rest[1];
	const itemsFile = rest[2];
	if (adHocCount > 1 || (adHocCount === 1 && command !== "add")) {
		usage();
	}
	if (command === "check" && length === 2 && file !== undefined) {
		if (date !== null) {
			usage();
		}
		check(file);
		return;
	}
	const isStatus = command === "status" && length === 2;
	const isAdd = command === "add" && length === 3;
	if (file === undefined || (!isStatus && !isAdd)) {
		usage();
	}

	// Bad --date stops before reading
	const today = jakartaToday();
	if (date !== null) {
		const problem = runDateProblem(date, today);
		if (problem !== null) {
			fail(problem);
		}
	}
	if (isStatus) {
		status(file, date);
	} else if (itemsFile !== undefined) {
		add(file, itemsFile, date || today, adHocCount === 1);
	}
}

if (import.meta.main) {
	main(process.argv.slice(2));
}
