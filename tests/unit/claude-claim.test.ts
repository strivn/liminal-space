// @vitest-environment node
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vitest";
import { ANSWER_WAIT_MS } from "../../worker/src/claude.ts";
import {
	type Access,
	loadWorker,
	migratedDatabase,
	ownerRequest,
	startAccess,
	workerEnv,
} from "../fixtures/worker-in-node.ts";
import { ASK_PATH } from "../support/owner.ts";

const ENTRY = "arxiv:2601.00001";
const MINUTE = 60_000;

let access: Access;
let db: DatabaseSync;
let anthropic: http.Server;
let asked: http.ServerResponse[];
let running: Promise<unknown>[];

function event(name: string, data: object): string {
	return `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`;
}

// Stays open until the test writes
function startAnswer(response: http.ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(
		event("message_start", {
			message: {
				id: "msg_standin",
				type: "message",
				role: "assistant",
				content: [],
				model: "claude-sonnet-5-5",
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 25, output_tokens: 1 },
			},
		}) +
			event("content_block_start", {
				index: 0,
				content_block: { type: "text", text: "" },
			}),
	);
}

function say(response: http.ServerResponse, text: string): void {
	response.write(
		event("content_block_delta", {
			index: 0,
			delta: { type: "text_delta", text: text },
		}),
	);
}

function finish(response: http.ServerResponse): void {
	response.end(
		event("content_block_stop", { index: 0 }) +
			event("message_delta", {
				delta: { stop_reason: "end_turn", stop_sequence: null },
				usage: { output_tokens: 9 },
			}) +
			event("message_stop", {}),
	);
}

beforeEach(async () => {
	access = await startAccess();
	db = migratedDatabase();
	db.prepare(
		"INSERT INTO entries (id, date, seq, json, updated) VALUES (?, '2026-01-02', 1, ?, '')",
	).run(ENTRY, JSON.stringify({ id: ENTRY, title: "A paper" }));
	db.prepare(
		"INSERT INTO threads (id, entry_id, created) VALUES ('t1', ?, '')",
	).run(ENTRY);
	db.exec(
		"INSERT INTO comments (id, thread_id, text, created, author) VALUES ('q1', 't1', '@Claude why?', '', 'owner')",
	);
	asked = [];
	running = [];
	anthropic = http.createServer((request, response) => {
		request.resume();
		asked.push(response);
		startAnswer(response);
		say(response, "One. ");
	});
	await new Promise<void>((resolve) =>
		anthropic.listen(0, "127.0.0.1", resolve),
	);
	vi.useFakeTimers({
		toFake: [
			"Date",
			"setTimeout",
			"clearTimeout",
			"setInterval",
			"clearInterval",
		],
	});
	vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	anthropic.closeAllConnections();
	anthropic.close();
	await access.close();
});

async function ask(env = workerSettings()): Promise<Response> {
	const worker = await loadWorker();
	const request = await ownerRequest(access, ASK_PATH, {
		body: JSON.stringify({ entryId: ENTRY, threadId: "t1" }),
	});
	return await worker.fetch(request, env, {
		waitUntil: (work) => {
			running.push(work);
		},
	});
}

function workerSettings() {
	const { port } = anthropic.address() as AddressInfo;
	return workerEnv(access, db, {
		ANTHROPIC_API: `http://127.0.0.1:${port}`,
		ANTHROPIC_API_KEY: "test-key",
	});
}

// Reads until the text arrives
async function readUntil(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	text: string,
): Promise<void> {
	let seen = "";
	while (!seen.includes(text)) {
		const { value, done } = await reader.read();
		assert.ok(!done, `the answer ended before "${text}": ${seen}`);
		seen += new TextDecoder().decode(value);
	}
}

async function open(env = workerSettings()) {
	const response = await ask(env);
	assert.equal(response.status, 200);
	const reader = (response.body as ReadableStream<Uint8Array>).getReader();
	await readUntil(reader, "One.");
	return reader;
}

async function keepAnswering(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	minutes: number,
): Promise<void> {
	for (let minute = 1; minute <= minutes; minute++) {
		await vi.advanceTimersByTimeAsync(MINUTE);
		say(asked[0] as http.ServerResponse, `Minute ${minute}. `);
		await readUntil(reader, `Minute ${minute}.`);
	}
}

function replies(): unknown[] {
	return db.prepare("SELECT text FROM comments WHERE author = 'claude'").all();
}

test("a question is refused while its answer still arrives, however long that takes", async () => {
	const reader = await open();
	await keepAnswering(reader, 5);
	const second = await ask();
	assert.equal(second.status, 409);
	assert.equal(await second.text(), "answering");
	assert.equal(asked.length, 1);
	finish(asked[0] as http.ServerResponse);
	while (!(await reader.read()).done) {}
	await Promise.all(running);
	assert.equal(replies().length, 1);
});

test("a question whose answer went silent can be asked again after the limit", async () => {
	const reader = await open();
	await keepAnswering(reader, 3);
	const ended = assert.rejects(async () => {
		while (!(await reader.read()).done) {}
	});
	await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS + 1000);
	await ended;
	await Promise.all(running);
	assert.equal(replies().length, 0);
	const again = await open();
	assert.equal(asked.length, 2);
	finish(asked[1] as http.ServerResponse);
	while (!(await again.read()).done) {}
	await Promise.all(running);
});

test("a claim that can't be renewed doesn't stop the answer", async () => {
	const env = workerSettings();
	const { prepare } = env.DB;
	env.DB.prepare = (sql) => {
		if (sql.startsWith("UPDATE comments SET asked = ?1 WHERE id")) {
			throw new Error("D1 is down");
		}
		return prepare(sql);
	};
	const reader = await open(env);
	await keepAnswering(reader, 2);
	finish(asked[0] as http.ServerResponse);
	while (!(await reader.read()).done) {}
	await Promise.all(running);
	assert.equal(replies().length, 1);
	assert.ok(
		vi
			.mocked(console.log)
			.mock.calls.some((call) => String(call[0]).includes("not renewed")),
	);
});
