// Sync digests with the site
import { mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
	LOG_FILE_NAME,
	MAX_LOG_BYTES,
	RUN_ID,
} from "../../shared/log-protocol.ts";
import { errorCode } from "../../shared/narrow.ts";
import type { MonthLine } from "../../shared/site-data-shape.ts";
import { digestLine } from "../digests/digests-file.ts";
import {
	type FeedbackRow,
	feedbackFileOf,
	feedbackPath,
} from "../lib/feedback.ts";
import { jakartaToday } from "../lib/run-date.ts";
import { type StandoutRow, standoutsPath } from "../lib/standouts.ts";
import { requestWithRetry, SyncFailure, siteBase } from "./site-requests.ts";
import {
	countPapersToday,
	type DatabaseAccess,
	databaseAccessFromEnvironment,
	databaseFeedback,
	databaseLines,
	databaseQuery,
	databaseStandouts,
	readMarkIds,
} from "./sync/database.ts";
import { replaceFile } from "./sync/files.ts";
import { hostedLines } from "./sync/published-site.ts";
import { PULLED_NAME, push } from "./sync/push.ts";
import { pullStudies, pushStudies } from "./sync/study.ts";

const USAGE =
	"usage: node scripts/deploy/sync.ts push <digests file> | pull [--database] <digests file> | standouts --database <digests file> | count --database | log <run id> <YYYY-MM-DD>.md | push-study <study file> | pull-study [--database] <study file>";
const READ_MARKS_NAME = "digests.read.json";

async function sendLog(
	runId: string,
	date: string,
	file: string,
	clientId: string,
	clientSecret: string,
) {
	let log: string;
	try {
		log = readFileSync(file, "utf8");
	} catch (error) {
		throw new SyncFailure(`can't read ${file} (${errorCode(error)})`);
	}
	if (Buffer.byteLength(log) > MAX_LOG_BYTES) {
		throw new SyncFailure(
			`log failed: ${file} is larger than ${MAX_LOG_BYTES} bytes`,
		);
	}
	await requestWithRetry(
		`${siteBase()}/api/sync/logs`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"CF-Access-Client-Id": clientId,
				"CF-Access-Client-Secret": clientSecret,
			},
			body: JSON.stringify({ id: runId, date: date, log: log }),
		},
		"log",
		"the site",
	);
	console.log(`sent the log of run ${runId}, dated ${date}`);
}

function digestsTextOf(lines: MonthLine[]): string {
	const byDate = Map.groupBy(lines, (line) => line.date);
	const dates = Array.from(byDate.keys()).sort();
	let text = "";
	for (const date of dates) {
		const entries = (byDate.get(date) || []).flatMap((line) => line.entries);
		text += `${digestLine(date, entries)}\n`;
	}
	return text;
}

async function count() {
	const access = databaseAccessFromEnvironment();
	const papers = await countPapersToday(databaseQuery(access), jakartaToday());
	console.log(`papers today: ${papers}`);
}

async function pullStandouts(file: string) {
	const access = databaseAccessFromEnvironment();
	const rows = await databaseStandouts(databaseQuery(access));
	replaceFile(standoutsPath(file), `${JSON.stringify(rows)}\n`);
	console.log(`wrote ${rows.length} marked papers`);
}

async function pull(file: string, fromDatabase: boolean) {
	// Check ids before reading
	let access: DatabaseAccess | null = null;
	if (fromDatabase) {
		access = databaseAccessFromEnvironment();
	}

	const pulledPath = join(dirname(file), PULLED_NAME);
	let lines: MonthLine[];
	let readIds: string[] | null = null;
	let feedbackRows: FeedbackRow[] | null = null;
	let standoutRows: StandoutRow[] | null = null;
	if (access !== null) {
		const query = databaseQuery(access);
		[lines, readIds, feedbackRows, standoutRows] = await Promise.all([
			databaseLines(query),
			readMarkIds(query),
			databaseFeedback(query),
			databaseStandouts(query),
		]);
	} else {
		lines = await hostedLines();
	}
	const text = digestsTextOf(lines);
	replaceFile(file, text);
	replaceFile(pulledPath, text);
	// Only D1 holds read marks
	if (readIds !== null) {
		replaceFile(
			join(dirname(file), READ_MARKS_NAME),
			`${JSON.stringify(readIds)}\n`,
		);
	}
	if (feedbackRows !== null) {
		const feedback = feedbackFileOf(feedbackRows);
		mkdirSync(dirname(feedbackPath()), { recursive: true });
		replaceFile(feedbackPath(), `${JSON.stringify(feedback, null, 2)}\n`);
	}
	if (standoutRows !== null) {
		replaceFile(standoutsPath(file), `${JSON.stringify(standoutRows)}\n`);
	}

	let entryCount = 0;
	const dates = new Set<string>();
	for (const line of lines) {
		entryCount += line.entries.length;
		dates.add(line.date);
	}
	console.log(`pulled ${entryCount} entries over ${dates.size} days`);
}

async function main(args: string[]) {
	const command = args[0];
	// count takes no file
	if (command === "count") {
		if (args.length !== 2 || args[1] !== "--database") {
			console.error(USAGE);
			process.exitCode = 1;
			return;
		}
		try {
			await count();
		} catch (error) {
			if (!(error instanceof SyncFailure)) {
				throw error;
			}
			console.error(`sync.ts: ${error.message}`);
			process.exitCode = 1;
		}
		return;
	}
	const file = args[args.length - 1];
	const isStandouts =
		command === "standouts" && args.length === 3 && args[1] === "--database";
	const isPush = command === "push" && args.length === 2;
	const isPull = command === "pull" && args.length === 2;
	const isDatabasePull =
		command === "pull" && args.length === 3 && args[1] === "--database";
	const isPushStudy = command === "push-study" && args.length === 2;
	const isPullStudy = command === "pull-study" && args.length === 2;
	const isDatabasePullStudy =
		command === "pull-study" && args.length === 3 && args[1] === "--database";
	const runId = args[1] || "";
	const logName = LOG_FILE_NAME.exec(basename(file || ""));
	let logDate = "";
	if (logName !== null) {
		logDate = String(logName[1]);
	}
	const isLog =
		command === "log" &&
		args.length === 3 &&
		RUN_ID.test(runId) &&
		logDate !== "";
	if (
		file === undefined ||
		file.startsWith("--") ||
		(!isPush &&
			!isPull &&
			!isDatabasePull &&
			!isStandouts &&
			!isLog &&
			!isPushStudy &&
			!isPullStudy &&
			!isDatabasePullStudy)
	) {
		console.error(USAGE);
		process.exitCode = 1;
		return;
	}
	try {
		if (isPull || isDatabasePull) {
			await pull(file, isDatabasePull);
			return;
		}
		if (isPullStudy || isDatabasePullStudy) {
			await pullStudies(file, isDatabasePullStudy);
			return;
		}
		if (isStandouts) {
			await pullStandouts(file);
			return;
		}
		const clientId = process.env.ACCESS_SYNC_ID;
		const clientSecret = process.env.ACCESS_SYNC_SECRET;
		if (!clientId || !clientSecret) {
			throw new SyncFailure(
				"ACCESS_SYNC_ID and ACCESS_SYNC_SECRET must both be set",
			);
		}
		if (isLog) {
			await sendLog(runId, logDate, file, clientId, clientSecret);
			return;
		}
		if (isPushStudy) {
			await pushStudies(file, clientId, clientSecret);
			return;
		}
		await push(file, clientId, clientSecret);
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
