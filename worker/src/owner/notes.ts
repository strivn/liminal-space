import type {
	Comment,
	CommentAuthor,
	EntryNotes,
	FeedbackMark,
	OwnerState,
	ReadMark,
	SiteThread,
	Tags,
	Takeaway,
	TakeawaySource,
} from "../../../shared/owner-protocol.ts";
import type { SelectedFile } from "../../../shared/site-data-shape.ts";
import { answerCutoff } from "../claude.ts";
import {
	chunksOf,
	type Db,
	MAX_BOUND_VALUES,
	type Row,
	type Statement,
} from "../d1.ts";

// A reply follows its question
export function threadOrder(comment: string): string {
	return (
		`COALESCE((SELECT q.rowid FROM comments q WHERE q.id = ${comment}.answers), ` +
		`${comment}.rowid), ${comment}.rowid`
	);
}

const TAKEAWAY_COLUMNS =
	"id, entry_id, takeaway, recall_question, created, edited, source";

function takeawayOf(row: Row): Takeaway {
	return {
		id: String(row.id),
		text: String(row.takeaway),
		question: row.recall_question as string | null,
		created: String(row.created),
		edited: row.edited as string | null,
		source: row.source as TakeawaySource,
	};
}

function readMarkFromRow(row: Row): ReadMark {
	return {
		depth: row.depth as ReadMark["depth"],
		date: String(row.date),
	};
}

function feedbackFromRow(row: Row): FeedbackMark {
	return {
		mark: row.mark as FeedbackMark["mark"],
		date: String(row.date),
	};
}

function tagsFromRow(row: Row): Tags {
	const tags: Tags = {};
	if (row.to_read) {
		tags.toRead = true;
	}
	if (row.learn_first) {
		tags.learnFirst = true;
	}
	return tags;
}

function threadFromRow(row: Row): SiteThread {
	return {
		id: String(row.id),
		field: row.field as SiteThread["field"],
		passage: row.passage as string | null,
		occurrence: row.occurrence as number | null,
		highlight: row.highlight === 1,
		comments: [],
	};
}

function commentFromRow(row: Row, idColumn: "id" | "comment_id"): Comment {
	return {
		id: String(row[idColumn]),
		text: String(row.text),
		created: String(row.created),
		edited: row.edited as string | null,
		author: row.author as CommentAuthor,
	};
}

export async function readState(db: Db): Promise<OwnerState> {
	const answers = await db.batch([
		["SELECT entry_id, depth, date FROM read_state"],
		["SELECT entry_id, to_read, learn_first FROM tags"],
		[
			"SELECT id, entry_id, field, passage, occurrence, highlight FROM threads ORDER BY rowid",
		],
		[
			`SELECT id, thread_id, text, created, edited, author, answers, asked FROM comments c ORDER BY ${threadOrder("c")}`,
		],
		["SELECT entry_id, mark, date FROM feedback"],
		[`SELECT ${TAKEAWAY_COLUMNS} FROM takeaways ORDER BY created DESC`],
		["SELECT entry_id, date, note FROM standouts"],
	]);
	const [
		readRows = [],
		tagRows = [],
		threadRows = [],
		commentRows = [],
		feedbackRows = [],
		takeawayRows = [],
		standoutRows = [],
	] = answers.map((answer) => answer.results);

	const state: OwnerState = {
		read: Object.create(null),
		tags: Object.create(null),
		comments: Object.create(null),
		feedback: Object.create(null),
		takeaways: Object.create(null),
		standouts: Object.create(null),
	};
	for (const row of standoutRows) {
		state.standouts[String(row.entry_id)] = {
			date: row.date === null ? null : String(row.date),
			note: String(row.note),
		};
	}
	for (const row of readRows) {
		state.read[String(row.entry_id)] = readMarkFromRow(row);
	}
	for (const row of takeawayRows) {
		const entryId = String(row.entry_id);
		state.takeaways[entryId] ??= [];
		state.takeaways[entryId].push(takeawayOf(row));
	}
	for (const row of feedbackRows) {
		state.feedback[String(row.entry_id)] = feedbackFromRow(row);
	}
	for (const row of tagRows) {
		state.tags[String(row.entry_id)] = tagsFromRow(row);
	}
	const threads = new Map<string, SiteThread>();
	for (const row of threadRows) {
		const thread = threadFromRow(row);
		threads.set(thread.id, thread);
		const entryId = String(row.entry_id);
		state.comments[entryId] ??= [];
		state.comments[entryId].push(thread);
	}
	const answered = new Set(commentRows.map((row) => row.answers));
	const cutoff = answerCutoff();
	for (const row of commentRows) {
		const thread = threads.get(String(row.thread_id));
		if (thread === undefined) {
			continue;
		}
		thread.comments.push(commentFromRow(row, "id"));
		if (
			typeof row.asked === "string" &&
			row.asked > cutoff &&
			!answered.has(row.id)
		) {
			thread.answering = true;
		}
	}
	return state;
}

// Every marked paper, one query
export async function readSelected(db: Db): Promise<SelectedFile> {
	const answer = await db.run(
		"SELECT standouts.date, standouts.note, entries.json FROM standouts " +
			"JOIN entries ON entries.id = standouts.entry_id WHERE standouts.date IS NOT NULL",
	);
	return {
		papers: answer.results.map((row) => ({
			entry: JSON.parse(String(row.json)),
			date: String(row.date),
			note: String(row.note),
		})),
	};
}

const NOTE_TABLES = 5;

function noteStatements(ids: string[]): Statement[] {
	const marks = ids.map((_id, k) => `?${k + 1}`).join(", ");
	const queries = [
		`SELECT entry_id, depth, date FROM read_state WHERE entry_id IN (${marks})`,
		`SELECT entry_id, to_read, learn_first FROM tags WHERE entry_id IN (${marks})`,
		// Selections share this statement
		`SELECT entry_id, mark, date, NULL AS note FROM feedback WHERE entry_id IN (${marks}) ` +
			`UNION ALL SELECT entry_id, NULL, date, note FROM standouts WHERE date IS NOT NULL AND entry_id IN (${marks})`,
		"SELECT t.id, t.entry_id, t.field, t.passage, t.occurrence, t.highlight, " +
			"c.id AS comment_id, c.text, c.created, c.edited, c.author " +
			`FROM threads t LEFT JOIN comments c ON c.thread_id = t.id WHERE t.entry_id IN (${marks}) ` +
			`ORDER BY t.rowid, ${threadOrder("c")}`,
		`SELECT ${TAKEAWAY_COLUMNS} FROM takeaways WHERE entry_id IN (${marks}) ORDER BY created DESC`,
	];
	return queries.map((sql) => [sql, ...ids]);
}

export async function notesFor(
	db: Db,
	ids: string[],
): Promise<Map<string, EntryNotes>> {
	const notes = new Map<string, EntryNotes>();
	if (ids.length === 0) {
		return notes;
	}
	const answers = await db.batch(
		chunksOf(ids, MAX_BOUND_VALUES).flatMap(noteStatements),
	);

	const noteOf = (row: Row) => {
		const id = String(row.entry_id);
		let note = notes.get(id);
		if (note === undefined) {
			note = {
				read: null,
				tags: null,
				feedback: null,
				selected: null,
				threads: [],
				takeaways: [],
			};
			notes.set(id, note);
		}
		return note;
	};
	const threads = new Map<string, SiteThread>();
	const tables = answers.map((answer) => answer.results);
	for (const [
		readRows = [],
		tagRows = [],
		feedbackRows = [],
		threadRows = [],
		takeawayRows = [],
	] of chunksOf(tables, NOTE_TABLES)) {
		for (const row of takeawayRows) {
			noteOf(row).takeaways.push(takeawayOf(row));
		}
		for (const row of readRows) {
			noteOf(row).read = readMarkFromRow(row);
		}
		for (const row of tagRows) {
			noteOf(row).tags = tagsFromRow(row);
		}
		for (const row of feedbackRows) {
			if (row.mark === null) {
				noteOf(row).selected = {
					date: String(row.date),
					note: String(row.note),
				};
			} else {
				noteOf(row).feedback = feedbackFromRow(row);
			}
		}
		for (const row of threadRows) {
			const id = String(row.id);
			let thread = threads.get(id);
			if (thread === undefined) {
				thread = threadFromRow(row);
				threads.set(id, thread);
				noteOf(row).threads.push(thread);
			}
			if (row.comment_id !== null) {
				thread.comments.push(commentFromRow(row, "comment_id"));
			}
		}
	}
	return notes;
}
