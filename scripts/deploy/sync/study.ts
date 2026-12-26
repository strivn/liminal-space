import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { errorCode, isJsonObject } from "../../../shared/narrow.ts";
import { STUDY_WORDS_PATH } from "../../../shared/site-data-shape.ts";
import { MAX_STUDY_BYTES } from "../../../shared/study-protocol.ts";
import {
	askSite,
	mapInBatches,
	parseAnswer,
	SyncFailure,
	syncHeaders,
} from "../site-requests.ts";
import {
	DATABASE_UNREADABLE,
	type DatabaseQuery,
	databaseQuery,
	textRows,
} from "./database.ts";
import { replaceFile } from "./files.ts";

const STUDY_PULLED_NAME = "study.pulled.jsonl";
const STUDY_ROWS_PER_QUERY = 200;

type StudyLine = { id: string; line: string };

function studyLineOf(text: string): StudyLine | null {
	const study = parseAnswer(text);
	if (!isJsonObject(study) || typeof study.id !== "string") {
		return null;
	}
	return { id: study.id, line: JSON.stringify(study) };
}

function studiesOf(file: string): StudyLine[] {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			return [];
		}
		throw new SyncFailure(`can't read ${file} (${errorCode(error)})`);
	}
	const studies: StudyLine[] = [];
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

// Why the study was refused
async function sendStudy(
	headers: Record<string, string>,
	study: StudyLine,
): Promise<string | null> {
	const body = `{"study":${study.line}}`;
	if (Buffer.byteLength(body) > MAX_STUDY_BYTES) {
		return `the study is larger than ${MAX_STUDY_BYTES} bytes`;
	}
	const answer = parseAnswer(
		await askSite("push-study", "api/sync/study", headers, body),
	);
	if (isJsonObject(answer) && answer.outcome === "stored") {
		return null;
	}
	if (
		isJsonObject(answer) &&
		answer.outcome === "refused" &&
		Array.isArray(answer.problems)
	) {
		return answer.problems.join("; ");
	}
	throw new SyncFailure(
		`push-study failed: the site's answer for ${study.id} can't be read`,
	);
}

export async function pushStudies(studyFile: string): Promise<void> {
	const headers = syncHeaders();
	const pulledPath = join(dirname(studyFile), STUDY_PULLED_NAME);
	const pulled = new Set(studiesOf(pulledPath).map((study) => study.line));
	const changed = studiesOf(studyFile).filter(
		(study) => !pulled.has(study.line),
	);
	const refusals = await mapInBatches(changed, (study) =>
		sendStudy(headers, study),
	);
	for (const [k, study] of changed.entries()) {
		const refusal = refusals[k] ?? null;
		console.log(
			refusal === null
				? `stored ${study.id}`
				: `refused ${study.id}: ${refusal}`,
		);
	}
	const stored = refusals.filter((refusal) => refusal === null).length;
	const refused = refusals.length - stored;
	console.log(`stored ${stored}, refused ${refused}`);
	if (refused > 0) {
		process.exitCode = 1;
	} else if (stored > 0) {
		replaceFile(pulledPath, readFileSync(studyFile));
	}
}

async function databaseStudies(query: DatabaseQuery): Promise<StudyLine[]> {
	const studies: StudyLine[] = [];
	let after = "";
	while (true) {
		// biome-ignore lint/performance/noAwaitInLoops: each page starts where the one before it ended
		const rows = await query(
			`SELECT json FROM study WHERE id > ? ORDER BY id LIMIT ${STUDY_ROWS_PER_QUERY}`,
			[after],
		);
		for (const row of textRows(rows, "json")) {
			const study = studyLineOf(row.json);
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

async function hostedStudies(): Promise<StudyLine[]> {
	const unreadable = "pull-study failed: the site's study files can't be read";
	const index = parseAnswer(await askSite("pull-study", "data/index.json"));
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
		const text = await askSite("pull-study", one.file);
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
	const studies = fromDatabase
		? await databaseStudies(databaseQuery())
		: await hostedStudies();
	studies.sort((a, b) => (a.id < b.id ? -1 : 1));
	const text = studies.map((study) => `${study.line}\n`).join("");
	replaceFile(studyFile, text);
	replaceFile(join(dirname(studyFile), STUDY_PULLED_NAME), text);
	console.log(`pulled ${studies.length} studies`);
}
