import type {
	CommentsChange,
	FeedbackChange,
	PageComment,
	ReadChange,
	StandoutChange,
	TagsChange,
	TakeawayChange,
	TakeawaySource,
} from "../../../shared/owner-protocol.ts";
import {
	chunksOf,
	type Db,
	MAX_BOUND_VALUES,
	MAX_STATEMENTS,
	type Statement,
} from "../d1.ts";
import { BodyProblem } from "../respond.ts";

function multiRowInserts(
	head: string,
	tail: string,
	width: number,
	rows: unknown[][],
): Statement[] {
	const perStatement = Math.floor(MAX_BOUND_VALUES / width);
	const marks = `(${new Array(width).fill("?").join(", ")})`;
	return chunksOf(rows, perStatement).map((chunk) => [
		`${head} VALUES ${chunk.map(() => marks).join(", ")} ${tail}`,
		...chunk.flat(),
	]);
}

const UPSERT_READ =
	"INSERT INTO read_state (entry_id, depth, date) VALUES (?1, ?2, ?3) " +
	"ON CONFLICT(entry_id) DO UPDATE SET depth = excluded.depth, date = excluded.date";
const DELETE_READ = "DELETE FROM read_state WHERE entry_id = ?1";
const UPSERT_FEEDBACK =
	"INSERT INTO feedback (entry_id, mark, date) VALUES (?1, ?2, ?3) " +
	"ON CONFLICT(entry_id) DO UPDATE SET mark = excluded.mark, date = excluded.date";
const DELETE_FEEDBACK = "DELETE FROM feedback WHERE entry_id = ?1";
const DELETE_OK = "DELETE FROM feedback WHERE entry_id = ?1 AND mark = 'ok'";
const OK_IF_NO_MARK =
	"INSERT INTO feedback (entry_id, mark, date) VALUES (?1, 'ok', ?2) " +
	"ON CONFLICT(entry_id) DO NOTHING";
const OK_IF_READ =
	"INSERT INTO feedback (entry_id, mark, date) " +
	"SELECT entry_id, 'ok', ?2 FROM read_state WHERE entry_id = ?1 " +
	"ON CONFLICT(entry_id) DO NOTHING";
const MARK_STANDOUT =
	"INSERT INTO standouts (entry_id, date) SELECT id, ?2 FROM entries WHERE id = ?1 " +
	"ON CONFLICT(entry_id) DO UPDATE SET date = excluded.date";
const UNMARK_STANDOUT = "UPDATE standouts SET date = NULL WHERE entry_id = ?1";
const SET_NOTE =
	"UPDATE standouts SET note = ?2 WHERE entry_id = ?1 AND date IS NOT NULL";
const UPSERT_TAKEAWAY =
	"INSERT INTO takeaways (id, entry_id, takeaway, recall_question, created, edited, source) " +
	"VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) " +
	"ON CONFLICT(id) DO UPDATE SET takeaway = excluded.takeaway, recall_question = excluded.recall_question, " +
	"edited = excluded.edited WHERE takeaways.entry_id = excluded.entry_id";
const DELETE_TAKEAWAY = "DELETE FROM takeaways WHERE id = ?1 AND entry_id = ?2";
const UPSERT_TO_READ =
	"INSERT INTO tags (entry_id, to_read, learn_first) VALUES (?1, ?2, 0) " +
	"ON CONFLICT(entry_id) DO UPDATE SET to_read = excluded.to_read";
const UPSERT_LEARN_FIRST =
	"INSERT INTO tags (entry_id, to_read, learn_first) VALUES (?1, 0, ?2) " +
	"ON CONFLICT(entry_id) DO UPDATE SET learn_first = excluded.learn_first";
const DELETE_TAGS_OFF =
	"DELETE FROM tags WHERE entry_id = ?1 AND to_read = 0 AND learn_first = 0";
const THREAD_ENTRY = "SELECT entry_id FROM threads WHERE id = ?1";
const INSERT_THREAD =
	"INSERT INTO threads (id, entry_id, field, passage, occurrence, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
	"ON CONFLICT(id) DO NOTHING";
const INSERT_COMMENTS_HEAD =
	"INSERT INTO comments (id, thread_id, text, created, edited, author)";
const SAVE_COMMENTS_TAIL =
	"ON CONFLICT(id) DO UPDATE SET text = excluded.text, edited = excluded.edited " +
	"WHERE comments.thread_id = excluded.thread_id AND comments.author = 'owner'";
const SET_HIGHLIGHT = "UPDATE threads SET highlight = ?2 WHERE id = ?1";
const DELETE_EMPTY_THREAD =
	"DELETE FROM threads WHERE id = ?1 AND highlight = 0 AND NOT EXISTS (SELECT 1 FROM comments WHERE thread_id = ?1)";
const COMMENT_WIDTH = 6;

function commentRows(threadId: string, comments: PageComment[]): unknown[][] {
	return comments.map(({ id, text, created, edited }) => [
		id,
		threadId,
		text,
		created,
		edited,
		"owner",
	]);
}

export async function saveRead(db: Db, change: ReadChange): Promise<void> {
	const { id, depth, date } = change;
	if (depth === null) {
		await db.batch([
			[DELETE_READ, id],
			[DELETE_OK, id],
		]);
		return;
	}
	await db.batch([
		[UPSERT_READ, id, depth, date],
		[OK_IF_NO_MARK, id, date],
	]);
}

export async function saveTags(db: Db, change: TagsChange): Promise<void> {
	const upsert =
		change.tag === "learnFirst" ? UPSERT_LEARN_FIRST : UPSERT_TO_READ;
	await db.batch([
		[upsert, change.id, change.on ? 1 : 0],
		[DELETE_TAGS_OFF, change.id],
	]);
}

export async function saveFeedback(
	db: Db,
	{ id, mark, date }: FeedbackChange,
): Promise<void> {
	if (mark === null) {
		await db.batch([
			[DELETE_FEEDBACK, id],
			[OK_IF_READ, id, date],
		]);
	} else {
		await db.run(UPSERT_FEEDBACK, id, mark, date);
	}
}

export async function saveStandout(
	db: Db,
	change: StandoutChange,
): Promise<void> {
	if ("note" in change) {
		const answer = await db.run(SET_NOTE, change.id, change.note);
		if (answer.meta.changes === 0) {
			throw new BodyProblem("the paper is not marked");
		}
		return;
	}
	if (!change.marked) {
		await db.run(UNMARK_STANDOUT, change.id);
		return;
	}
	const answer = await db.run(MARK_STANDOUT, change.id, change.date);
	if (answer.meta.changes === 0) {
		throw new BodyProblem("no stored entry has that id");
	}
}

export async function saveTakeaway(
	db: Db,
	change: TakeawayChange,
): Promise<void> {
	if ("delete" in change) {
		await db.run(DELETE_TAKEAWAY, change.delete, change.entryId);
		return;
	}
	const { id, text, question, created, edited } = change.save;
	const answer = await db.run(
		UPSERT_TAKEAWAY,
		id,
		change.entryId,
		text,
		question,
		created,
		edited,
		"page",
	);
	if (answer.meta.changes === 0) {
		throw new BodyProblem("the takeaway belongs to another entry");
	}
}

export async function proposeTakeaway(
	db: Db,
	entryId: string,
	text: string,
	question: string,
	source: TakeawaySource,
): Promise<string | null> {
	const [, found] = await db.batch<{ title: unknown }>([
		[
			"INSERT INTO takeaways (id, entry_id, takeaway, recall_question, created, edited, source) " +
				"SELECT ?1, id, ?3, ?4, ?5, NULL, ?6 FROM entries WHERE id = ?2",
			crypto.randomUUID(),
			entryId,
			text,
			question,
			new Date().toISOString(),
			source,
		],
		[
			"SELECT json_extract(json, '$.title') AS title FROM entries WHERE id = ?1",
			entryId,
		],
	]);
	const row = found?.results[0];
	return row === undefined ? null : String(row.title);
}

export async function saveComments(
	db: Db,
	change: CommentsChange,
): Promise<void> {
	const thread = change.thread;
	const stored = await db.run<{ entry_id: string }>(THREAD_ENTRY, thread.id);
	const row = stored.results[0];
	if (row !== undefined && row.entry_id !== change.entryId) {
		throw new BodyProblem("the thread belongs to another entry");
	}
	const statements: Statement[] = [];
	const created =
		change.save[0]?.created ??
		(change.highlight === true ? new Date().toISOString() : null);
	if (created !== null) {
		statements.push([
			INSERT_THREAD,
			thread.id,
			change.entryId,
			thread.field,
			thread.passage,
			thread.occurrence,
			created,
		]);
	}
	if (change.highlight !== undefined) {
		statements.push([SET_HIGHLIGHT, thread.id, change.highlight ? 1 : 0]);
	}
	statements.push(
		...multiRowInserts(
			INSERT_COMMENTS_HEAD,
			SAVE_COMMENTS_TAIL,
			COMMENT_WIDTH,
			commentRows(thread.id, change.save),
		),
	);
	for (const ids of chunksOf(change.delete, MAX_BOUND_VALUES - 1)) {
		const marks = ids.map(() => "?").join(", ");
		statements.push([
			`DELETE FROM comments WHERE thread_id = ? AND id IN (${marks})`,
			thread.id,
			...ids,
		]);
	}
	statements.push([DELETE_EMPTY_THREAD, thread.id]);

	if (statements.length + 1 > MAX_STATEMENTS) {
		throw new BodyProblem(
			`the change needs more than ${MAX_STATEMENTS} database statements`,
			413,
		);
	}
	await db.batch(statements);
}
