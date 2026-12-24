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
import { countOne, MAX_BOUND_VALUES, type QueryCost, runBatch } from "../d1.ts";

type Row = Record<string, unknown>;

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

function addTagFromRow(tags: Tags, row: Row): void {
	if (row.to_read) {
		tags.toRead = true;
	}
	if (row.learn_first) {
		tags.learnFirst = true;
	}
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

export async function readState(
	db: D1Database,
	count: (cost: QueryCost) => void,
): Promise<OwnerState> {
	const answers = await runBatch(
		db,
		[
			db.prepare("SELECT entry_id, depth, date FROM read_state"),
			db.prepare("SELECT entry_id, to_read, learn_first FROM tags"),
			db.prepare(
				"SELECT id, entry_id, field, passage, occurrence, highlight FROM threads ORDER BY rowid",
			),
			db.prepare(
				`SELECT id, thread_id, text, created, edited, author, answers, asked FROM comments c ORDER BY ${threadOrder("c")}`,
			),
			db.prepare("SELECT entry_id, mark, date FROM feedback"),
			db.prepare(
				`SELECT ${TAKEAWAY_COLUMNS} FROM takeaways ORDER BY created DESC`,
			),
			db.prepare("SELECT entry_id, date, note FROM standouts"),
		],
		count,
	);
	const readRows = answers[0];
	const tagRows = answers[1];
	const threadRows = answers[2];
	const commentRowsRead = answers[3];
	const feedbackRows = answers[4];
	const takeawayRows = answers[5];
	const standoutRows = answers[6];
	if (
		readRows === undefined ||
		tagRows === undefined ||
		threadRows === undefined ||
		commentRowsRead === undefined ||
		feedbackRows === undefined ||
		takeawayRows === undefined ||
		standoutRows === undefined
	) {
		throw new Error("D1 answered fewer statements than it was given");
	}

	const state: OwnerState = {
		read: Object.create(null),
		tags: Object.create(null),
		comments: Object.create(null),
		feedback: Object.create(null),
		takeaways: Object.create(null),
		standouts: Object.create(null),
	};
	for (const row of standoutRows.results) {
		state.standouts[String(row.entry_id)] = {
			date: row.date === null ? null : String(row.date),
			note: String(row.note),
		};
	}
	for (const row of readRows.results) {
		state.read[String(row.entry_id)] = readMarkFromRow(row);
	}
	for (const row of takeawayRows.results) {
		const entryId = String(row.entry_id);
		let list = state.takeaways[entryId];
		if (list === undefined) {
			list = [];
			state.takeaways[entryId] = list;
		}
		list.push(takeawayOf(row));
	}
	for (const row of feedbackRows.results) {
		state.feedback[String(row.entry_id)] = feedbackFromRow(row);
	}
	for (const row of tagRows.results) {
		const tags: Tags = {};
		addTagFromRow(tags, row);
		state.tags[String(row.entry_id)] = tags;
	}
	const threads = new Map<string, SiteThread>();
	for (const row of threadRows.results) {
		const thread = threadFromRow(row);
		threads.set(thread.id, thread);
		const entryId = String(row.entry_id);
		let list = state.comments[entryId];
		if (list === undefined) {
			list = [];
			state.comments[entryId] = list;
		}
		list.push(thread);
	}
	const answered = new Set(commentRowsRead.results.map((row) => row.answers));
	const cutoff = answerCutoff();
	for (const row of commentRowsRead.results) {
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
export async function readSelected(
	db: D1Database,
	count: (cost: QueryCost) => void,
): Promise<SelectedFile> {
	const answer = await countOne(
		db
			.prepare(
				"SELECT standouts.date, standouts.note, entries.json FROM standouts " +
					"JOIN entries ON entries.id = standouts.entry_id WHERE standouts.date IS NOT NULL",
			)
			.all<Row>(),
		count,
	);
	return {
		papers: answer.results.map((row) => ({
			entry: JSON.parse(String(row.json)),
			date: String(row.date),
			note: String(row.note),
		})),
	};
}

export async function notesFor(
	db: D1Database,
	ids: string[],
	count: (cost: QueryCost) => void,
): Promise<Map<string, EntryNotes>> {
	const notes = new Map<string, EntryNotes>();
	if (ids.length === 0) {
		return notes;
	}
	const statements: D1PreparedStatement[] = [];
	for (let start = 0; start < ids.length; start += MAX_BOUND_VALUES) {
		const chunk = ids.slice(start, start + MAX_BOUND_VALUES);
		const marks = chunk.map((_id, k) => `?${k + 1}`).join(", ");
		statements.push(
			db
				.prepare(
					`SELECT entry_id, depth, date FROM read_state WHERE entry_id IN (${marks})`,
				)
				.bind(...chunk),
			db
				.prepare(
					`SELECT entry_id, to_read, learn_first FROM tags WHERE entry_id IN (${marks})`,
				)
				.bind(...chunk),
			// Selections share this statement
			db
				.prepare(
					`SELECT entry_id, mark, date, NULL AS note FROM feedback WHERE entry_id IN (${marks}) ` +
						`UNION ALL SELECT entry_id, NULL, date, note FROM standouts WHERE date IS NOT NULL AND entry_id IN (${marks})`,
				)
				.bind(...chunk),
			db
				.prepare(
					"SELECT t.id, t.entry_id, t.field, t.passage, t.occurrence, t.highlight, " +
						"c.id AS comment_id, c.text, c.created, c.edited, c.author " +
						`FROM threads t LEFT JOIN comments c ON c.thread_id = t.id WHERE t.entry_id IN (${marks}) ` +
						`ORDER BY t.rowid, ${threadOrder("c")}`,
				)
				.bind(...chunk),
			db
				.prepare(
					`SELECT ${TAKEAWAY_COLUMNS} FROM takeaways WHERE entry_id IN (${marks}) ORDER BY created DESC`,
				)
				.bind(...chunk),
		);
	}
	const answers = await runBatch(db, statements, count);

	const noteOf = (id: string) => {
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
	for (let k = 0; k < answers.length; k += 5) {
		const readRows = answers[k];
		const tagRows = answers[k + 1];
		const feedbackRows = answers[k + 2];
		const threadRows = answers[k + 3];
		const takeawayRows = answers[k + 4];
		if (
			readRows === undefined ||
			tagRows === undefined ||
			feedbackRows === undefined ||
			threadRows === undefined ||
			takeawayRows === undefined
		) {
			throw new Error("D1 answered fewer statements than it was given");
		}
		for (const row of takeawayRows.results) {
			noteOf(String(row.entry_id)).takeaways.push(takeawayOf(row));
		}
		for (const row of readRows.results) {
			noteOf(String(row.entry_id)).read = readMarkFromRow(row);
		}
		for (const row of tagRows.results) {
			const tags: Tags = {};
			addTagFromRow(tags, row);
			noteOf(String(row.entry_id)).tags = tags;
		}
		for (const row of feedbackRows.results) {
			const note = noteOf(String(row.entry_id));
			if (row.mark === null) {
				note.selected = { date: String(row.date), note: String(row.note) };
			} else {
				note.feedback = feedbackFromRow(row);
			}
		}
		for (const row of threadRows.results) {
			const id = String(row.id);
			let thread = threads.get(id);
			if (thread === undefined) {
				thread = threadFromRow(row);
				threads.set(id, thread);
				noteOf(String(row.entry_id)).threads.push(thread);
			}
			if (row.comment_id !== null) {
				thread.comments.push(commentFromRow(row, "comment_id"));
			}
		}
	}
	return notes;
}
