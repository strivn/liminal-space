import { isJsonObject } from "../../shared/narrow.ts";
import {
	MAX_STUDY_BYTES,
	type StudyAnswer,
	studyProblems,
} from "../../shared/study-protocol.ts";
import type { Db } from "./d1.ts";
import { BodyProblem, changeRoute, json } from "./respond.ts";

const ENTRY_SQL = "SELECT json FROM entries WHERE id = ?1";
const REPLACE_SQL =
	"INSERT INTO study (id, json, updated) VALUES (?1, ?2, ?3) " +
	"ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated = excluded.updated";

async function storeStudy(db: Db, body: unknown): Promise<StudyAnswer> {
	if (!isJsonObject(body) || !isJsonObject(body.study)) {
		throw new BodyProblem('body has no "study" object');
	}
	const study = body.study;
	const id = typeof study.id === "string" ? study.id : null;
	const refused = (problems: string[]): StudyAnswer => ({
		id: id,
		outcome: "refused",
		problems: problems,
	});
	if (id === null) {
		return refused(["the study has no id"]);
	}
	const entry = await db.run<{ json: string }>(ENTRY_SQL, id);
	const stored = entry.results[0];
	if (stored === undefined) {
		return refused(["the database holds no entry with the study's id"]);
	}
	const parsed: unknown = JSON.parse(stored.json);
	if (!isJsonObject(parsed)) {
		throw new Error(`the stored entry ${id} is not an object`);
	}
	const problems = studyProblems(study, parsed);
	if (problems.length > 0) {
		return refused(problems);
	}
	await db.run(
		REPLACE_SQL,
		id,
		JSON.stringify(study),
		new Date().toISOString(),
	);
	return { id: id, outcome: "stored" };
}

export const answerStudyPush = changeRoute(
	MAX_STUDY_BYTES,
	"study push failed",
	async ({ body, db }) => json(await storeStudy(db, body)),
);
