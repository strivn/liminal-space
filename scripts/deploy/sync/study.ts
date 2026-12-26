import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { errorCode, isJsonObject } from "../../../shared/narrow.ts";
import { STUDY_WORDS_PATH } from "../../../shared/site-data-shape.ts";
import { MAX_STUDY_BYTES } from "../../../shared/study-protocol.ts";
import {
	mapInBatches,
	parseAnswer,
	requestWithRetry,
	SyncFailure,
	siteBase,
} from "../site-requests.ts";
import {
	DATABASE_UNREADABLE,
	type DatabaseAccess,
	type DatabaseQuery,
	databaseQuery,
	requiredEnvironment,
} from "./database.ts";
import { replaceFile } from "./files.ts";

const STUDY_PULLED_NAME = "study.pulled.jsonl";
const STUDY_ROWS_PER_QUERY = 200;

function studyLineOf(text: string): { id: string; line: string } | null {
	const study = parseAnswer(text);
	if (!isJsonObject(study) || typeof study.id !== "string") {
		return null;
	}
	return { id: study.id, line: JSON.stringify(study) };
}

function studiesOf(file: string): { id: string; line: string }[] {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			return [];
		}
		throw new SyncFailure(`can't read ${file} (${errorCode(error)})`);
	}
	const studies: { id: string; line: string }[] = [];
	const lines = text.split("\n");
	for (let k = 0; k < lines.length; k++) {
		const content = lines[k] ?? "";
		if (content === "") {
			continue;
		}
		const study = studyLineOf(content);
		if (study === null) {
			throw new SyncFailure(`line ${k + 1} of ${file} is not a study`);
		}
		studies.push(study);
	}
	return studies;
}

export async function pushStudies(
	studyFile: string,
	clientId: string,
	clientSecret: string,
): Promise<void> {
	const pulledPath = join(dirname(studyFile), STUDY_PULLED_NAME);
	const pulled = new Set(studiesOf(pulledPath).map((study) => study.line));
	const changed = studiesOf(studyFile).filter(
		(study) => !pulled.has(study.line),
	);
	if (changed.length === 0) {
		console.log("stored 0, refused 0");
		return;
	}
	const url = `${siteBase()}/api/sync/study`;
	const headers = {
		"Content-Type": "application/json",
		"CF-Access-Client-Id": clientId,
		"CF-Access-Client-Secret": clientSecret,
	};
	const outcomes = await mapInBatches(
		changed,
		async (study): Promise<{ kind: "stored" | "refused"; log: string }> => {
			const body = `{"study":${study.line}}`;
			if (Buffer.byteLength(body) > MAX_STUDY_BYTES) {
				return {
					kind: "refused",
					log: `refused ${study.id}: the study is larger than ${MAX_STUDY_BYTES} bytes`,
				};
			}
			const text = await requestWithRetry(
				url,
				{ method: "POST", headers: headers, body: body },
				"push-study",
				"the site",
			);
			const answer = parseAnswer(text);
			if (isJsonObject(answer) && answer.outcome === "stored") {
				return { kind: "stored", log: `stored ${study.id}` };
			}
			if (
				isJsonObject(answer) &&
				answer.outcome === "refused" &&
				Array.isArray(answer.problems)
			) {
				return {
					kind: "refused",
					log: `refused ${study.id}: ${answer.problems.join("; ")}`,
				};
			}
			throw new SyncFailure(
				`push-study failed: the site's answer for ${study.id} can't be read`,
			);
		},
	);
	let stored = 0;
	let refused = 0;
	for (const outcome of outcomes) {
		if (outcome.kind === "stored") {
			stored += 1;
		} else {
			refused += 1;
		}
		console.log(outcome.log);
	}
	console.log(`stored ${stored}, refused ${refused}`);
	if (refused > 0) {
		process.exitCode = 1;
		return;
	}
	replaceFile(pulledPath, readFileSync(studyFile));
}

async function databaseStudies(
	query: DatabaseQuery,
): Promise<{ id: string; line: string }[]> {
	const studies: { id: string; line: string }[] = [];
	let after = "";
	while (true) {
		// biome-ignore lint/performance/noAwaitInLoops: each page starts where the one before it ended
		const rows = await query(
			`SELECT json FROM study WHERE id > ? ORDER BY id LIMIT ${STUDY_ROWS_PER_QUERY}`,
			[after],
		);
		for (const row of rows) {
			const study =
				isJsonObject(row) && typeof row.json === "string"
					? studyLineOf(row.json)
					: null;
			if (study === null) {
				throw new SyncFailure(DATABASE_UNREADABLE);
			}
			studies.push(study);
		}
		const last = studies.at(-1);
		if (rows.length < STUDY_ROWS_PER_QUERY || last === undefined) {
			return studies;
		}
		after = last.id;
	}
}

async function hostedStudies(): Promise<{ id: string; line: string }[]> {
	const base = siteBase();
	const get = { method: "GET", headers: {}, body: null };
	const unreadable = "pull-study failed: the site's study files can't be read";
	const index = parseAnswer(
		await requestWithRetry(
			`${base}/data/index.json`,
			get,
			"pull-study",
			"the site",
		),
	);
	if (!isJsonObject(index) || !Array.isArray(index.days)) {
		throw new SyncFailure(unreadable);
	}
	const named: { id: string; file: string }[] = [];
	for (const day of index.days) {
		if (!isJsonObject(day) || !Array.isArray(day.entries)) {
			throw new SyncFailure(unreadable);
		}
		for (const entry of day.entries) {
			if (!isJsonObject(entry) || entry.study === undefined) {
				continue;
			}
			if (
				typeof entry.id !== "string" ||
				typeof entry.study !== "string" ||
				!STUDY_WORDS_PATH.test(entry.study)
			) {
				throw new SyncFailure(unreadable);
			}
			named.push({ id: entry.id, file: entry.study });
		}
	}
	return mapInBatches(named, async (one) => {
		const text = await requestWithRetry(
			`${base}/${one.file}`,
			get,
			"pull-study",
			"the site",
		);
		const study = studyLineOf(text);
		if (study === null || study.id !== one.id) {
			throw new SyncFailure(unreadable);
		}
		return study;
	});
}

export async function pullStudies(
	studyFile: string,
	fromDatabase: boolean,
): Promise<void> {
	let studies: { id: string; line: string }[];
	if (fromDatabase) {
		const access: DatabaseAccess = {
			token: requiredEnvironment("CLOUDFLARE_API_TOKEN"),
			accountId: requiredEnvironment("CLOUDFLARE_ACCOUNT_ID"),
			databaseId: requiredEnvironment("D1_DATABASE_ID"),
		};
		studies = await databaseStudies(databaseQuery(access));
	} else {
		studies = await hostedStudies();
	}
	studies.sort((a, b) => (a.id < b.id ? -1 : 1));
	const text = studies.map((study) => `${study.line}\n`).join("");
	replaceFile(studyFile, text);
	replaceFile(join(dirname(studyFile), STUDY_PULLED_NAME), text);
	console.log(`pulled ${studies.length} studies`);
}
