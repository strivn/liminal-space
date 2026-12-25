import assert from "node:assert/strict";
import { afterAll, beforeAll, beforeEach, describe, test } from "vitest";
import { isJsonObject } from "../../shared/narrow.ts";
import {
	MAX_ID_LENGTH,
	OWNER_TEXT_CHARS,
} from "../../shared/owner-protocol.ts";
import {
	type Access,
	migratedDatabase,
	startAccess,
	workerEnv,
} from "../fixtures/worker-in-node.ts";
import { countedDb, noCost } from "../support/counted-db.ts";
import {
	type BodyProblem,
	type OwnerWorker,
	startOwnerWorker,
	workerModule,
} from "../support/owner-worker.ts";
import { storeEntry } from "../support/seeds.ts";

const ENTRY = "arxiv:2610.00001";
const OTHER = "arxiv:2610.00002";
const CREATED = "2026-09-27T15:00:00.000Z";
const PAGE_CREATED = "2026-09-27T16:20:00.000Z";
const PAGE_EDITED = "2026-09-27T16:25:00.000Z";

type Change =
	| { entryId: string; save: Record<string, unknown> }
	| { entryId: string; delete: string };
type Checks = { takeawayChangeOf(body: unknown): Change };
type Store = {
	saveTakeaway(db: unknown, change: Change): Promise<void>;
	proposeTakeaway(
		db: unknown,
		entryId: string,
		text: string,
		question: string,
		source: "claude.ai" | "ChatGPT",
	): Promise<string | null>;
};
type Respond = { BodyProblem: new (message: string) => BodyProblem };

let worker: OwnerWorker;
let checks: Checks;
let store: Store;
let respond: Respond;
let access: Access;

beforeAll(async () => {
	worker = await startOwnerWorker();
	checks = await workerModule<Checks>("owner/checks.ts");
	store = await workerModule<Store>("owner/store.ts");
	respond = await workerModule<Respond>("respond.ts");
	access = await startAccess();
});
afterAll(async () => {
	await worker.stop();
	await access.close();
});
beforeEach(async () => {
	await worker.db.batch([
		worker.db.prepare("DELETE FROM takeaways"),
		worker.db.prepare("DELETE FROM entries"),
	]);
});

function pageSave(
	id: string,
	text: string,
	extra: Record<string, unknown> = {},
) {
	return {
		id: id,
		text: text,
		question: null,
		created: PAGE_CREATED,
		edited: PAGE_EDITED,
		...extra,
	};
}

async function storeTakeaway(
	id: string,
	entryId: string,
	text: string,
	source = "claude.ai",
) {
	await worker.db
		.prepare(
			"INSERT INTO takeaways (id, entry_id, takeaway, recall_question, created, edited, source) VALUES (?1, ?2, ?3, NULL, ?4, NULL, ?5)",
		)
		.bind(id, entryId, text, CREATED, source)
		.run();
}

async function rowsOf(entryId: string) {
	const answer = await worker.db
		.prepare(
			"SELECT id, takeaway, recall_question, created, edited, source FROM takeaways WHERE entry_id = ?1 ORDER BY id",
		)
		.bind(entryId)
		.all();
	return answer.results.filter(isJsonObject);
}

function refusalOf(body: unknown): BodyProblem {
	try {
		checks.takeawayChangeOf(body);
	} catch (error) {
		assert.ok(
			error instanceof respond.BodyProblem,
			`a refusal, not ${String(error)}`,
		);
		return error;
	}
	throw new Error("the check took the body");
}

describe("an edit changes the words, never where the takeaway came from", () => {
	test("an edit keeps the takeaway's entry, time and source, and sets its edited time", async () => {
		await storeTakeaway("k1", ENTRY, "Monitorability is fragile");
		await store.saveTakeaway(
			countedDb(worker.db),
			checks.takeawayChangeOf({
				entryId: ENTRY,
				save: pageSave("k1", "Monitorability is fragile under training"),
			}),
		);
		assert.deepEqual(await rowsOf(ENTRY), [
			{
				id: "k1",
				takeaway: "Monitorability is fragile under training",
				recall_question: null,
				created: CREATED,
				edited: PAGE_EDITED,
				source: "claude.ai",
			},
		]);
		assert.deepEqual(await rowsOf(OTHER), []);
	});

	test("an edit naming another entry is refused with 400 and changes nothing", async () => {
		await storeTakeaway("k1", ENTRY, "Monitorability is fragile");
		await assert.rejects(
			store.saveTakeaway(
				countedDb(worker.db),
				checks.takeawayChangeOf({
					entryId: OTHER,
					save: pageSave("k1", "Overwritten from another entry"),
				}),
			),
			(error: unknown) => {
				assert.ok(error instanceof respond.BodyProblem);
				assert.equal((error as BodyProblem).status, 400);
				assert.equal(error.message, "the takeaway belongs to another entry");
				return true;
			},
		);
		const [row] = await rowsOf(ENTRY);
		assert.equal(row?.takeaway, "Monitorability is fragile");
		assert.equal(row?.edited, null);
		assert.deepEqual(await rowsOf(OTHER), []);
	});

	test('a new takeaway from the page is stored with "page" as its source and the time the page gave', async () => {
		await store.saveTakeaway(
			countedDb(worker.db),
			checks.takeawayChangeOf({
				entryId: ENTRY,
				save: pageSave("k2", "Mine", { edited: null }),
			}),
		);
		const [row] = await rowsOf(ENTRY);
		assert.equal(row?.source, "page");
		assert.equal(row?.created, PAGE_CREATED);
	});
});

describe("a delete reaches only its own entry's takeaway", () => {
	test("a delete naming another entry deletes nothing", async () => {
		await storeTakeaway("k1", ENTRY, "Monitorability is fragile");
		await store.saveTakeaway(
			countedDb(worker.db),
			checks.takeawayChangeOf({ entryId: OTHER, delete: "k1" }),
		);
		assert.equal((await rowsOf(ENTRY)).length, 1);
	});

	test("a delete naming its own entry removes the takeaway", async () => {
		await storeTakeaway("k1", ENTRY, "Monitorability is fragile");
		await store.saveTakeaway(
			countedDb(worker.db),
			checks.takeawayChangeOf({ entryId: ENTRY, delete: "k1" }),
		);
		assert.deepEqual(await rowsOf(ENTRY), []);
	});
});

describe("a takeaway change reads only the rows it touches", () => {
	// 2,000 takeaways, one statement
	async function fillTakeaways() {
		await worker.db
			.prepare(
				"WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999) " +
					"INSERT INTO takeaways (id, entry_id, takeaway, recall_question, created, edited, source) " +
					"SELECT 'filler-' || i, 'arxiv:2000.' || printf('%05d', i), 'filler', NULL, ?1, NULL, 'page' FROM n",
			)
			.bind(CREATED)
			.run();
	}

	const changes: [string, () => Change][] = [
		[
			"adds a takeaway",
			() => ({
				entryId: ENTRY,
				save: pageSave("new-one", "New", { edited: null }),
			}),
		],
		[
			"edits one of the takeaways",
			() => ({
				entryId: "arxiv:2000.00007",
				save: pageSave("filler-7", "Edited"),
			}),
		],
		[
			"deletes one of the takeaways",
			() => ({ entryId: "arxiv:2000.00008", delete: "filler-8" }),
		],
	];
	for (const [name, build] of changes) {
		test(`a page that ${name} reads at most 5 database rows among 2,000 takeaways, in one query`, async () => {
			await fillTakeaways();
			const cost = noCost();
			await store.saveTakeaway(
				countedDb(worker.db, cost),
				checks.takeawayChangeOf(build()),
			);
			assert.ok(cost.rowsRead <= 5, `read ${cost.rowsRead} rows`);
			assert.equal(cost.queries, 1);
		});
	}

	test("propose_takeaway among 300 entries and 2,000 takeaways reads at most 5 rows in at most 2 queries", async () => {
		await fillTakeaways();
		await worker.db
			.prepare(
				"WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 299) " +
					"INSERT INTO entries (id, date, seq, json, updated) " +
					"SELECT 'arxiv:2610.' || printf('%05d', i), '2026-09-' || printf('%02d', i % 30 + 1), i + 1, " +
					"json_object('id', 'arxiv:2610.' || printf('%05d', i), 'title', 'Title ' || i), ?1 FROM n",
			)
			.bind(CREATED)
			.run();
		const cost = noCost();
		const title = await store.proposeTakeaway(
			countedDb(worker.db, cost),
			"arxiv:2610.00150",
			"Monitorability is fragile",
			"Why?",
			"claude.ai",
		);
		assert.equal(title, "Title 150");
		assert.ok(cost.rowsRead <= 5, `read ${cost.rowsRead} rows`);
		assert.ok(cost.queries <= 2, `ran ${cost.queries} queries`);
	});

	test("propose_takeaway for an id that no digest holds saves nothing and finds no entry", async () => {
		const title = await store.proposeTakeaway(
			countedDb(worker.db),
			"arxiv:2601.99999",
			"A takeaway",
			"A question",
			"claude.ai",
		);
		assert.equal(title, null);
		assert.deepEqual(await rowsOf("arxiv:2601.99999"), []);
	});
});

describe("a takeaway change the Worker can't use is refused whole", () => {
	const GOOD = pageSave("k1", "A takeaway", { edited: null });
	const refused: [string, unknown][] = [
		["no id", { entryId: ENTRY, save: { ...GOOD, id: undefined } }],
		[
			"a created time that isn't a UTC time",
			{ entryId: ENTRY, save: { ...GOOD, created: "yesterday" } },
		],
		[
			"a question that isn't text",
			{ entryId: ENTRY, save: { ...GOOD, question: 7 } },
		],
		["no entry id", { save: GOOD }],
		[
			"an entry id longer than the limit",
			{ entryId: "x".repeat(MAX_ID_LENGTH + 1), save: GOOD },
		],
	];
	for (const [name, body] of refused) {
		test(`a takeaway change with ${name} is refused with 400`, () => {
			assert.equal(refusalOf(body).status, 400);
		});
	}

	test("an empty question is read as no question", () => {
		const taken = checks.takeawayChangeOf({
			entryId: ENTRY,
			save: { ...GOOD, question: "" },
		});
		assert.ok("save" in taken);
		assert.equal(taken.save.question, null);
	});
});

describe("propose_takeaway saves from a chat, and caps its text as the owner's route does", () => {
	// One tools/call over SQLite D1
	async function propose(args: Record<string, unknown>) {
		const mcp = await workerModule<{
			answerMcpMessage(
				request: Request,
				env: unknown,
				ctx: unknown,
				log: Record<string, unknown>,
			): Promise<Response>;
		}>("mcp/protocol.ts");
		const db = migratedDatabase();
		storeEntry(db, "2026-09-27", { id: ENTRY, title: "A paper" });
		const log = {
			method: "POST",
			path: "/liminal-space/mcp",
			status: 0,
			queries: 0,
			rowsRead: 0,
			rowsWritten: 0,
		};
		const request = new Request("https://ivan.wiryadi.com/liminal-space/mcp", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "propose_takeaway",
					arguments: { id: ENTRY, app: "claude.ai", ...args },
				},
			}),
		});
		const answer = await mcp.answerMcpMessage(
			request,
			workerEnv(access, db),
			{},
			log,
		);
		const body: {
			result?: { isError?: boolean; content?: { text: string }[] };
			error?: { code: number; message: string };
		} = await answer.json();
		const saved = db
			.prepare("SELECT takeaway, recall_question, source FROM takeaways")
			.all();
		return { body: body, saved: saved };
	}

	const LIMIT = OWNER_TEXT_CHARS;

	test("security: a takeaway and a question of exactly 10,000 characters are saved on the entry, with the app as the source", async () => {
		const { body, saved } = await propose({
			takeaway: "t".repeat(LIMIT),
			question: "q".repeat(LIMIT),
		});
		assert.match(
			body.result?.content?.[0]?.text ?? "",
			/^Saved the takeaway on "A paper"/,
		);
		assert.equal(saved.length, 1);
		assert.equal(saved[0]?.takeaway, "t".repeat(LIMIT));
		assert.equal(saved[0]?.recall_question, "q".repeat(LIMIT));
		assert.equal(saved[0]?.source, "claude.ai");
	});

	for (const [field, args] of [
		["a takeaway", { takeaway: "t".repeat(LIMIT + 1), question: "Why?" }],
		[
			"a recall question",
			{ takeaway: "A takeaway", question: "q".repeat(LIMIT + 1) },
		],
	] as const) {
		test(`security: ${field} of ${LIMIT + 1} characters is refused as invalid params, saying it is too long, and nothing is saved`, async () => {
			const { body, saved } = await propose(args);
			assert.equal(body.error?.code, -32602);
			assert.match(body.error?.message ?? "", /too long/);
			assert.deepEqual(saved, []);
		});
	}

	test("an empty takeaway and a missing question are refused, and nothing is saved", async () => {
		const empty = await propose({ takeaway: "   ", question: "Why?" });
		assert.equal(empty.body.result?.isError, true);
		assert.match(
			empty.body.result?.content?.[0]?.text ?? "",
			/The takeaway is empty/,
		);
		assert.deepEqual(empty.saved, []);
		const noQuestion = await propose({ takeaway: "A takeaway", question: "" });
		assert.equal(noQuestion.body.result?.isError, true);
		assert.match(
			noQuestion.body.result?.content?.[0]?.text ?? "",
			/The question is missing/,
		);
		assert.deepEqual(noQuestion.saved, []);
	});

	test("an app other than claude.ai or ChatGPT is refused", async () => {
		const { body, saved } = await propose({
			takeaway: "A takeaway",
			question: "Why?",
			app: "Bard",
		});
		assert.equal(body.error?.code, -32602);
		assert.deepEqual(saved, []);
	});
});
