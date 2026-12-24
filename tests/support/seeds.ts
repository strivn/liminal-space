import type { DatabaseSync } from "node:sqlite";
import type { JsonObject } from "../../shared/narrow.ts";

export function storeEntry(
	db: DatabaseSync,
	date: string,
	entry: JsonObject,
): void {
	db.prepare(
		"INSERT INTO entries (id, date, seq, json, updated) VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM entries), ?, ?)",
	).run(String(entry.id), date, JSON.stringify(entry), `${date}T00:00:00.000Z`);
}

export function storeRead(
	db: DatabaseSync,
	entryId: string,
	depth: "abstract" | "paper",
	date: string,
): void {
	db.prepare(
		"INSERT INTO read_state (entry_id, depth, date) VALUES (?, ?, ?)",
	).run(entryId, depth, date);
}

export function storeStandout(
	db: DatabaseSync,
	entryId: string,
	date: string | null,
	note = "",
): void {
	db.prepare(
		"INSERT INTO standouts (entry_id, date, note) VALUES (?, ?, ?)",
	).run(entryId, date, note);
}

// A thread holding one comment
export function storeThread(
	db: DatabaseSync,
	entryId: string,
	thread: { id: string; commentId: string; text: string; created: string },
): void {
	db.prepare(
		"INSERT INTO threads (id, entry_id, created) VALUES (?, ?, ?)",
	).run(thread.id, entryId, thread.created);
	db.prepare(
		"INSERT INTO comments (id, thread_id, text, created) VALUES (?, ?, ?, ?)",
	).run(thread.commentId, thread.id, thread.text, thread.created);
}
