import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, test } from "vitest";
import type { D1 } from "../support/cloud.ts";
import {
	type BodyProblem,
	ignoreCost,
	type OwnerWorker,
	startOwnerWorker,
	workerModule,
} from "../support/owner-worker.ts";

const ENTRY = "arxiv:2601.00001";
const DAY = "2026-12-01";
const NEXT_DAY = "2026-12-02";

type Store = {
	saveRead(
		db: D1,
		change: { id: string; depth: string | null; date: string },
		count: typeof ignoreCost,
	): Promise<void>;
	saveFeedback(
		db: D1,
		change: { id: string; mark: string | null; date: string },
		count: typeof ignoreCost,
	): Promise<void>;
};
type Checks = {
	feedbackChangeOf(body: unknown): unknown;
};

let worker: OwnerWorker;
let store: Store;
let checks: Checks;

// One Worker per file
beforeAll(async () => {
	worker = await startOwnerWorker();
	store = await workerModule<Store>("owner/store.ts");
	checks = await workerModule<Checks>("owner/checks.ts");
});
afterAll(async () => {
	await worker.stop();
});
beforeEach(async () => {
	await worker.db.batch([
		worker.db.prepare("DELETE FROM read_state"),
		worker.db.prepare("DELETE FROM feedback"),
	]);
});

async function markOf(id: string): Promise<string | null> {
	const answer = await worker.db
		.prepare("SELECT mark FROM feedback WHERE entry_id = ?1")
		.bind(id)
		.all();
	const row = answer.results[0] as { mark: string } | undefined;
	if (row === undefined) {
		return null;
	}
	return row.mark;
}

async function isRead(id: string): Promise<boolean> {
	const answer = await worker.db
		.prepare("SELECT 1 AS found FROM read_state WHERE entry_id = ?1")
		.bind(id)
		.all();
	return answer.results.length === 1;
}

function read(depth: string | null, date = DAY): Promise<void> {
	return store.saveRead(
		worker.db,
		{ id: ENTRY, depth: depth, date: date },
		ignoreCost,
	);
}

function feedback(mark: string | null, date = DAY): Promise<void> {
	return store.saveFeedback(
		worker.db,
		{ id: ENTRY, mark: mark, date: date },
		ignoreCost,
	);
}

test("Saving a read mark on a paper with no like or dislike stores OK", async () => {
	await read("paper");
	assert.equal(await isRead(ENTRY), true);
	assert.equal(await markOf(ENTRY), "ok");
});

test("Saving a read mark on a liked or disliked paper keeps the like or dislike", async () => {
	for (const mark of ["like", "dislike"]) {
		await feedback(mark);
		await read("abstract");
		assert.equal(await markOf(ENTRY), mark, `a ${mark}`);
		await read(null);
		await feedback(null);
	}
});

test("A like or dislike replaces OK", async () => {
	await read("paper");
	assert.equal(await markOf(ENTRY), "ok");
	await feedback("like");
	assert.equal(await markOf(ENTRY), "like");
	await feedback("dislike");
	assert.equal(await markOf(ENTRY), "dislike");
});

test("Removing a like or dislike from a read paper stores OK again", async () => {
	await read("paper");
	await feedback("like", NEXT_DAY);
	await feedback(null, NEXT_DAY);
	assert.equal(await markOf(ENTRY), "ok");
});

test("Removing a like or dislike from an unread paper leaves no mark", async () => {
	await feedback("dislike");
	await feedback(null);
	assert.equal(await markOf(ENTRY), null);
});

test("Removing the read mark removes OK but keeps a like or dislike", async () => {
	await read("paper");
	await read(null);
	assert.equal(await isRead(ENTRY), false);
	assert.equal(await markOf(ENTRY), null);

	await read("paper");
	await feedback("like");
	await read(null);
	assert.equal(await isRead(ENTRY), false);
	assert.equal(await markOf(ENTRY), "like");
});

test("The feedback route refuses OK: only like, dislike or nothing", () => {
	const body = (mark: unknown) => ({ id: ENTRY, mark: mark, date: DAY });
	for (const taken of ["like", "dislike", null]) {
		assert.deepEqual(checks.feedbackChangeOf(body(taken)), body(taken));
	}
	for (const refused of ["ok", "OK", "love", "", 1, undefined]) {
		assert.throws(
			() => checks.feedbackChangeOf(body(refused)),
			/mark must be "dislike", "like" or null/,
			`the mark ${String(refused)}`,
		);
	}
});

test("A read mark and its OK are written together or not at all", async () => {
	await worker.db
		.prepare(
			"CREATE TRIGGER refuse_ok BEFORE INSERT ON feedback WHEN NEW.mark = 'ok' " +
				"BEGIN SELECT RAISE(ABORT, 'no OK today'); END",
		)
		.run();
	try {
		await assert.rejects(read("paper"), (error: Error | BodyProblem) =>
			/no OK today/.test(error.message),
		);
		assert.equal(await isRead(ENTRY), false);
		assert.equal(await markOf(ENTRY), null);
	} finally {
		await worker.db.prepare("DROP TRIGGER refuse_ok").run();
	}
});
