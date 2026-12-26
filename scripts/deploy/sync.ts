// Sync digests with the site
import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
	LOG_FILE_NAME,
	MAX_LOG_BYTES,
	RUN_ID,
} from "../../shared/log-protocol.ts";
import type { MonthLine } from "../../shared/site-data-shape.ts";
import { digestLine } from "../digests/digests-file.ts";
import { feedbackFileOf, feedbackPath } from "../lib/feedback.ts";
import { jakartaToday } from "../lib/run-date.ts";
import { standoutsPath } from "../lib/standouts.ts";
import { askSite, SyncFailure, syncHeaders } from "./site-requests.ts";
import {
	countPapersToday,
	databaseFeedback,
	databaseLines,
	databaseQuery,
	databaseStandouts,
	readMarkIds,
} from "./sync/database.ts";
import { readFile, replaceFile } from "./sync/files.ts";
import { hostedLines } from "./sync/published-site.ts";
import { PULLED_NAME, push } from "./sync/push.ts";
import { pullStudies, pushStudies } from "./sync/study.ts";

const USAGE =
	"usage: node scripts/deploy/sync.ts push <digests file> | pull [--database] <digests file> | standouts --database <digests file> | count --database | log <run id> <YYYY-MM-DD>.md | push-study <study file> | pull-study [--database] <study file>";
const READ_MARKS_NAME = "digests.read.json";

async function sendLog(runId: string, date: string, file: string) {
	const headers = syncHeaders();
	const log = readFile(file).toString("utf8");
	if (Buffer.byteLength(log) > MAX_LOG_BYTES) {
		throw new SyncFailure(
			`log failed: ${file} is larger than ${MAX_LOG_BYTES} bytes`,
		);
	}
	const body = JSON.stringify({ id: runId, date: date, log: log });
	await askSite("log", "api/sync/logs", headers, body);
	console.log(`sent the log of run ${runId}, dated ${date}`);
}

async function count() {
	const papers = await countPapersToday(databaseQuery(), jakartaToday());
	console.log(`papers today: ${papers}`);
}

async function pullStandouts(file: string) {
	const rows = await databaseStandouts(databaseQuery());
	replaceFile(standoutsPath(file), `${JSON.stringify(rows)}\n`);
	console.log(`wrote ${rows.length} marked papers`);
}

function writeDigests(file: string, lines: MonthLine[]) {
	const byDate = Map.groupBy(lines, (line) => line.date);
	const text = [...byDate.keys()]
		.sort()
		.map((date) => {
			const entries = (byDate.get(date) ?? []).flatMap((line) => line.entries);
			return `${digestLine(date, entries)}\n`;
		})
		.join("");
	replaceFile(file, text);
	replaceFile(join(dirname(file), PULLED_NAME), text);
}

// Only D1 holds the marks
async function pullFromDatabase(file: string): Promise<MonthLine[]> {
	const query = databaseQuery();
	const [lines, readIds, feedbackRows, standoutRows] = await Promise.all([
		databaseLines(query),
		readMarkIds(query),
		databaseFeedback(query),
		databaseStandouts(query),
	]);
	writeDigests(file, lines);
	const readMarks = join(dirname(file), READ_MARKS_NAME);
	replaceFile(readMarks, `${JSON.stringify(readIds)}\n`);
	const feedback = feedbackFileOf(feedbackRows);
	mkdirSync(dirname(feedbackPath()), { recursive: true });
	replaceFile(feedbackPath(), `${JSON.stringify(feedback, null, 2)}\n`);
	replaceFile(standoutsPath(file), `${JSON.stringify(standoutRows)}\n`);
	return lines;
}

async function pullFromSite(file: string): Promise<MonthLine[]> {
	const lines = await hostedLines();
	writeDigests(file, lines);
	return lines;
}

async function pull(file: string, fromDatabase: boolean) {
	const lines = fromDatabase
		? await pullFromDatabase(file)
		: await pullFromSite(file);
	const entryCount = lines.flatMap((line) => line.entries).length;
	const days = new Set(lines.map((line) => line.date)).size;
	console.log(`pulled ${entryCount} entries over ${days} days`);
}

function commandOf(args: string[]): (() => Promise<void>) | null {
	const [command, ...rest] = args;
	const file = rest.at(-1);
	if (command === "count" && rest.length === 1 && rest[0] === "--database") {
		return count;
	}
	if (file === undefined || file.startsWith("--") || rest.length > 2) {
		return null;
	}
	if (command === "log") {
		const runId = rest[0] ?? "";
		const date = LOG_FILE_NAME.exec(basename(file))?.[1];
		if (rest.length !== 2 || !RUN_ID.test(runId) || date === undefined) {
			return null;
		}
		return () => sendLog(runId, date, file);
	}
	const fromDatabase = rest.length === 2;
	if (fromDatabase && rest[0] !== "--database") {
		return null;
	}
	switch (command) {
		case "pull":
			return () => pull(file, fromDatabase);
		case "pull-study":
			return () => pullStudies(file, fromDatabase);
		case "standouts":
			return fromDatabase ? () => pullStandouts(file) : null;
		case "push":
			return fromDatabase ? null : () => push(file);
		case "push-study":
			return fromDatabase ? null : () => pushStudies(file);
		default:
			return null;
	}
}

async function main(args: string[]) {
	const run = commandOf(args);
	if (run === null) {
		console.error(USAGE);
		process.exitCode = 1;
		return;
	}
	try {
		await run();
	} catch (error) {
		if (!(error instanceof SyncFailure)) {
			throw error;
		}
		console.error(`sync.ts: ${error.message}`);
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
