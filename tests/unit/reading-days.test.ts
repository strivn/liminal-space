import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, beforeEach, test, vi } from "vitest";
import { readCounts } from "../../site/page/state.ts";
import type { ReadState } from "../../site/page/types.ts";
import type { D1 } from "../support/cloud.ts";
import {
	type OwnerWorker,
	startOwnerWorker,
	workerModule,
} from "../support/owner-worker.ts";

type Cost = { rowsRead: number; rowsWritten: number };
type McpModule = {
	answerMcp(
		request: Request,
		env: unknown,
		log: object,
		count: (cost: Cost) => void,
	): Promise<Response>;
};
type RpcBody = {
	result?: { content: { text: string }[] };
	error?: { code: number; message: string };
};
type ReadingDays = {
	today: string;
	latest: string | null;
	days: { date: string; papers: number; read: number; full: number }[];
};

const INVALID_PARAMS = -32602;
// 23 December in Jakarta, 22 December in UTC
const JAKARTA_MORNING = new Date("2026-12-22T18:00:00Z");

let worker: OwnerWorker;
let mcp: McpModule;
let seq = 0;

beforeAll(async () => {
	worker = await startOwnerWorker();
	mcp = await workerModule<McpModule>("mcp.ts");
});
afterAll(async () => {
	await worker.stop();
});
beforeEach(async () => {
	await worker.db.batch([
		worker.db.prepare("DELETE FROM entries"),
		worker.db.prepare("DELETE FROM read_state"),
	]);
	vi.useFakeTimers({ now: JAKARTA_MORNING, toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
});

async function call(args: object, db: D1 = worker.db) {
	const costs: Cost[] = [];
	const request = new Request("https://ivan.wiryadi.com/liminal-space/mcp", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "get_reading_days", arguments: args },
		}),
	});
	const answer = await mcp.answerMcp(request, { DB: db }, {}, (cost) => {
		costs.push(cost);
	});
	const body: RpcBody = await answer.json();
	return { body: body, costs: costs };
}

function textOf(body: RpcBody): string {
	const text = body.result?.content[0]?.text;
	assert.ok(text !== undefined, JSON.stringify(body));
	return text;
}

async function readingDays(args: object = {}): Promise<ReadingDays> {
	return JSON.parse(textOf((await call(args)).body));
}

async function addEntry(date: string, type: string, depth: string | null) {
	seq += 1;
	const id = `entry-${seq}`;
	await worker.db
		.prepare(
			"INSERT INTO entries (id, date, seq, json, updated) VALUES (?1, ?2, ?3, ?4, ?2)",
		)
		.bind(id, date, seq, JSON.stringify({ id: id, type: type }))
		.run();
	if (depth !== null) {
		await worker.db
			.prepare(
				"INSERT INTO read_state (entry_id, depth, date) VALUES (?1, ?2, ?3)",
			)
			.bind(id, depth, date)
			.run();
	}
	return { id: id, type: type };
}

// Days end 23 December 2026
async function fillDays(firstBack: number, lastBack: number) {
	await worker.db
		.prepare(
			"WITH RECURSIVE n(i) AS (SELECT ?1 * 15 UNION ALL SELECT i + 1 FROM n WHERE i < ?2 * 15 + 14) " +
				"INSERT INTO entries (id, date, seq, json, updated) " +
				"SELECT 'filler-' || i, date('2026-12-23', '-' || (i / 15) || ' days'), -1 - i, " +
				"json_object('type', 'paper', 'title', 'Title ' || i), '' FROM n",
		)
		.bind(firstBack, lastBack)
		.run();
	await worker.db
		.prepare(
			"INSERT OR IGNORE INTO read_state (entry_id, depth, date) SELECT id, 'paper', date FROM entries",
		)
		.run();
}

function rowsRead(costs: Cost[]): number {
	return costs.reduce((sum, cost) => sum + cost.rowsRead, 0);
}

test("a day's counts match the page's heatmap: news and an old read mark don't count, and only a paper read in full counts as full", async () => {
	const marks: [string, string | null][] = [
		["paper", "abstract"],
		["paper", "abstract"],
		["paper", "paper"],
		["paper", "read"],
		["paper", null],
		["news", "abstract"],
		["article", null],
	];
	const entries: { id: string; type: string }[] = [];
	const state: ReadState = {};
	for (const [type, depth] of marks) {
		const entry = await addEntry("2026-12-23", type, depth);
		entries.push(entry);
		if (depth === "abstract" || depth === "paper" || depth === "read") {
			state[entry.id] = { depth: depth, date: "2026-12-23" };
		}
	}
	const heatmap = readCounts(entries, state);
	const answer = await readingDays();
	assert.deepEqual(answer.days, [
		{
			date: "2026-12-23",
			papers: heatmap.total,
			read: heatmap.read,
			full: heatmap.papers,
		},
	]);
	assert.deepEqual([heatmap.total, heatmap.read, heatmap.papers], [5, 3, 1]);
});

test("the days end today in Jakarta, oldest first, and leave out a day without papers", async () => {
	await addEntry("2026-12-20", "paper", null);
	await addEntry("2026-12-21", "paper", null);
	await addEntry("2026-12-22", "news", null);
	await addEntry("2026-12-23", "paper", null);
	await addEntry("2026-12-24", "paper", null);
	const answer = await readingDays({ days: 3 });
	assert.equal(answer.today, "2026-12-23");
	assert.deepEqual(
		answer.days.map((day) => day.date),
		["2026-12-21", "2026-12-23"],
	);
});

test("latest is the newest digest's date, even outside the days asked for", async () => {
	await addEntry("2026-10-01", "paper", null);
	await addEntry("2026-11-05", "news", null);
	const answer = await readingDays({ days: 1 });
	assert.deepEqual(answer, {
		today: "2026-12-23",
		latest: "2026-11-05",
		days: [],
	});
});

test("without any digest, latest is null and days is empty", async () => {
	const answer = await readingDays();
	assert.equal(answer.latest, null);
	assert.deepEqual(answer.days, []);
});

test("security: days that isn't a whole number from 1 to 84 is refused before any database query", async () => {
	for (const days of [0, 85, -1, 1.5, "14", null, [14]]) {
		const { body, costs } = await call({ days: days });
		assert.equal(body.error?.code, INVALID_PARAMS, JSON.stringify(days));
		assert.equal(costs.length, 0, JSON.stringify(days));
	}
	for (const days of [1, 84]) {
		assert.equal((await call({ days: days })).body.error, undefined);
	}
});

test("one call makes one trip to the database with two statements", async () => {
	let trips = 0;
	const db: D1 = {
		prepare: (sql) => worker.db.prepare(sql),
		batch: (statements) => {
			trips += 1;
			return worker.db.batch(statements);
		},
	};
	const { costs } = await call({ days: 84 }, db);
	assert.equal(trips, 1);
	assert.equal(costs.length, 2);
});

test("a year of older entries doesn't raise the rows a call reads", async () => {
	await fillDays(0, 13);
	const before = rowsRead((await call({ days: 14 })).costs);
	await fillDays(14, 378);
	const after = rowsRead((await call({ days: 14 })).costs);
	assert.ok(before > 0);
	assert.equal(after, before);
});

test("news in the days asked for doesn't raise the rows a call reads", async () => {
	await fillDays(0, 13);
	const before = rowsRead((await call({ days: 14 })).costs);
	for (let k = 0; k < 20; k++) await addEntry("2026-12-20", "news", null);
	const after = rowsRead((await call({ days: 14 })).costs);
	assert.equal(after, before);
});

test("84 full days answer in under 8 KB", async () => {
	await fillDays(0, 83);
	const { body } = await call({ days: 84 });
	const text = textOf(body);
	const answer: ReadingDays = JSON.parse(text);
	assert.equal(answer.days.length, 84);
	const bytes = new TextEncoder().encode(text).length;
	assert.ok(bytes < 8 * 1024, `${bytes} bytes`);
});
