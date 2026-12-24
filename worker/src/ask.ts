import { isJsonObject, type JsonObject } from "../../shared/narrow.ts";
import type { ReplyOutcome } from "../../shared/notify-protocol.ts";
import {
	type AskRefusal,
	MAX_ID_LENGTH,
	MAX_OWNER_BODY_BYTES,
	openQuestion,
} from "../../shared/owner-protocol.ts";
import {
	type AnswerOutcome,
	type AskContext,
	answerCutoff,
	streamAnswer,
} from "./claude.ts";
import { counter, runBatch } from "./d1.ts";
import type { Env, RequestLog } from "./env.ts";
import { notifyReply } from "./notify.ts";
import { threadOrder } from "./owner/notes.ts";
import { BodyProblem, readJson } from "./respond.ts";

const REFUSAL_STATUS: Record<AskRefusal, number> = {
	notSetUp: 503,
	budget: 402,
	failed: 502,
};

const SELECT_THREAD =
	"SELECT field, passage FROM threads WHERE id = ?1 AND entry_id = ?2";
const SELECT_COMMENTS = `SELECT id, text, author FROM comments c WHERE thread_id = ?1 ORDER BY ${threadOrder("c")}`;
const SELECT_ENTRY = "SELECT json FROM entries WHERE id = ?1";
const INSERT_REPLY =
	"INSERT INTO comments (id, thread_id, text, created, edited, author, answers) " +
	"SELECT ?1, ?2, ?3, ?4, NULL, 'claude', ?5 " +
	"WHERE EXISTS (SELECT 1 FROM comments WHERE thread_id = ?2 AND id = ?5) " +
	"AND NOT EXISTS (SELECT 1 FROM comments WHERE thread_id = ?2 AND answers = ?5)";

// One call per question
const CLAIM_QUESTION =
	"UPDATE comments SET asked = ?1 WHERE thread_id = ?2 AND id = ?3 " +
	"AND (asked IS NULL OR asked <= ?4) " +
	"AND NOT EXISTS (SELECT 1 FROM comments WHERE thread_id = ?2 AND answers = ?3)";
const RENEW_MS = 60_000;
const RENEW_QUESTION =
	"UPDATE comments SET asked = ?1 WHERE id = ?2 AND asked = ?3";
const RELEASE_QUESTION =
	"UPDATE comments SET asked = NULL WHERE id = ?1 AND asked = ?2";

function plain(log: RequestLog, status: number, body: string, reason: string) {
	log.reason = reason;
	return new Response(body, {
		status: status,
		headers: { "Cache-Control": "no-store" },
	});
}

function refusal(log: RequestLog, name: AskRefusal, reason: string) {
	return plain(log, REFUSAL_STATUS[name], name, reason);
}

function askIdsOf(body: unknown): { entryId: string; threadId: string } | null {
	if (!isJsonObject(body)) {
		return null;
	}
	const { entryId, threadId } = body;
	for (const id of [entryId, threadId]) {
		if (typeof id !== "string" || id === "" || id.length > MAX_ID_LENGTH) {
			return null;
		}
	}
	return { entryId: String(entryId), threadId: String(threadId) };
}

function httpAddress(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	try {
		const address = new URL(value);
		if (address.protocol === "https:" || address.protocol === "http:") {
			return address.href;
		}
	} catch {
		return null;
	}
	return null;
}

function paperUrlsOf(entryId: string, entry: JsonObject): string[] {
	if (entryId.startsWith("arxiv:")) {
		const id = entryId.slice("arxiv:".length);
		return [`https://arxiv.org/html/${id}`, `https://arxiv.org/pdf/${id}`];
	}
	if (Array.isArray(entry.links)) {
		for (const link of entry.links) {
			if (isJsonObject(link) && link.label === "PDF") {
				const address = httpAddress(link.url);
				if (address !== null) {
					return [address];
				}
			}
		}
	}
	const address = httpAddress(entry.url);
	if (address !== null) {
		return [address];
	}
	return [];
}

function textOrNull(value: unknown): string | null {
	if (typeof value === "string" && value !== "") {
		return value;
	}
	return null;
}

function contextOf(
	entryId: string,
	place: Record<string, unknown> | undefined,
	comments: Record<string, unknown>[],
	entryJson: unknown,
): { context: AskContext; questionId: string } | string {
	if (place === undefined) {
		return "no such thread";
	}
	if (typeof entryJson !== "string") {
		return "no such entry";
	}
	const entry: unknown = JSON.parse(entryJson);
	if (!isJsonObject(entry) || typeof entry.title !== "string") {
		return "the entry can't be read";
	}
	if (comments.length === 0) {
		return "the thread has no comment";
	}
	const question = openQuestion(comments);
	if (question === null) {
		return "the thread has no unanswered comment that mentions @Claude";
	}
	let passage: AskContext["passage"] = null;
	if (
		(place.field === "title" || place.field === "abstract") &&
		typeof place.passage === "string"
	) {
		passage = { field: place.field, text: place.passage };
	}
	let authors: string[] = [];
	if (Array.isArray(entry.authors)) {
		authors = entry.authors.filter((name) => typeof name === "string");
	}
	const context: AskContext = {
		entryId: entryId,
		title: entry.title,
		authors: authors,
		venue: textOrNull(entry.venue),
		abstract: textOrNull(entry.abstract),
		passage: passage,
		// Later comments aren't asked
		thread: comments
			.slice(0, comments.indexOf(question) + 1)
			.map((comment) => ({
				author: comment.author === "claude" ? "claude" : "owner",
				text: String(comment.text),
			})),
		paperUrls: paperUrlsOf(entryId, entry),
	};
	return { context: context, questionId: String(question.id) };
}

async function saveReply(
	env: Env,
	threadId: string,
	questionId: string,
	text: string,
): Promise<boolean> {
	const saved = await env.DB.prepare(INSERT_REPLY)
		.bind(
			crypto.randomUUID(),
			threadId,
			text,
			new Date().toISOString(),
			questionId,
		)
		.run();
	return saved.meta.changes > 0;
}

// Renews the claim until released
function holdQuestion(
	env: Env,
	questionId: string,
	claimed: string,
): () => Promise<void> {
	let asked = claimed;
	let renewing = Promise.resolve();
	async function renew() {
		const now = new Date().toISOString();
		try {
			await env.DB.prepare(RENEW_QUESTION).bind(now, questionId, asked).run();
			asked = now;
		} catch (error) {
			let name = "Error";
			if (error instanceof Error) {
				name = error.name;
			}
			console.log(
				JSON.stringify({ claude: "question not renewed", errorName: name }),
			);
		}
	}
	const timer = setInterval(() => {
		renewing = renewing.then(renew);
	}, RENEW_MS);
	return async () => {
		clearInterval(timer);
		await renewing;
		await releaseQuestion(env, questionId, asked);
	};
}

// A failed release expires
async function releaseQuestion(
	env: Env,
	questionId: string,
	asked: string,
): Promise<void> {
	try {
		await env.DB.prepare(RELEASE_QUESTION).bind(questionId, asked).run();
	} catch (error) {
		let name = "Error";
		if (error instanceof Error) {
			name = error.name;
		}
		console.log(
			JSON.stringify({ claude: "question not released", errorName: name }),
		);
	}
}

async function tellOwner(
	env: Env,
	entry: { id: string; title: string },
	outcome: ReplyOutcome,
): Promise<void> {
	try {
		await notifyReply(env, entry, outcome);
	} catch (error) {
		let name = "Error";
		if (error instanceof Error) {
			name = error.name;
		}
		console.log(
			JSON.stringify({ claude: "notification not sent", errorName: name }),
		);
	}
}

async function finish(
	outcome: Promise<AnswerOutcome>,
	env: Env,
	entry: { id: string; title: string },
	threadId: string,
	questionId: string,
	release: () => Promise<void>,
	writer: WritableStreamDefaultWriter<Uint8Array>,
): Promise<void> {
	let told: ReplyOutcome | null = "failed";
	try {
		const answer = await outcome;
		if (!answer.ok) {
			throw new Error(answer.refusal);
		}
		const saved = await saveReply(env, threadId, questionId, answer.text);
		// Nothing to announce unsaved
		told = saved ? "replied" : null;
		// The page reads state next
		await release();
		await writer.close();
	} catch (error) {
		let name = "Error";
		if (error instanceof Error) {
			name = error.name;
		}
		console.log(JSON.stringify({ claude: "not saved", errorName: name }));
		await release();
		await writer.abort(error).catch(() => {});
	}
	if (told !== null) await tellOwner(env, entry, told);
}

export async function answerAsk(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	let body: unknown;
	try {
		body = await readJson(request, MAX_OWNER_BODY_BYTES);
	} catch (error) {
		if (!(error instanceof BodyProblem)) {
			throw error;
		}
		if (error.status === 413) {
			return plain(log, 413, "body is too large", "body is too large");
		}
		return plain(log, 400, error.message, error.message);
	}
	const ids = askIdsOf(body);
	if (ids === null) {
		return plain(
			log,
			400,
			"body is not an entry id and a thread id",
			"body is not an entry id and a thread id",
		);
	}
	if (!env.ANTHROPIC_API_KEY) {
		return refusal(log, "notSetUp", "no Anthropic key is set");
	}

	const count = counter(log);
	let answers: D1Result<Record<string, unknown>>[];
	try {
		answers = await runBatch(
			env.DB,
			[
				env.DB.prepare(SELECT_THREAD).bind(ids.threadId, ids.entryId),
				env.DB.prepare(SELECT_COMMENTS).bind(ids.threadId),
				env.DB.prepare(SELECT_ENTRY).bind(ids.entryId),
			],
			count,
		);
	} catch (error) {
		let reason = "thread read failed";
		if (error instanceof Error) {
			reason = `${reason}: ${error.message}`;
		}
		return refusal(log, "failed", reason);
	}
	const rows = (statement: number) => answers[statement]?.results ?? [];
	const comments = rows(1);
	const found = contextOf(ids.entryId, rows(0)[0], comments, rows(2)[0]?.json);
	if (typeof found === "string") {
		return plain(log, 400, found, found);
	}
	const { context, questionId } = found;
	const asked = new Date().toISOString();
	let claimed: D1Result<Record<string, unknown>>[];
	try {
		claimed = await runBatch(
			env.DB,
			[
				env.DB.prepare(CLAIM_QUESTION).bind(
					asked,
					ids.threadId,
					questionId,
					answerCutoff(),
				),
			],
			count,
		);
	} catch (error) {
		let reason = "question claim failed";
		if (error instanceof Error) {
			reason = `${reason}: ${error.message}`;
		}
		return refusal(log, "failed", reason);
	}
	if (!claimed[0]?.meta.changes) {
		const reason = "an answer to this question is already on its way";
		return plain(log, 409, "answering", reason);
	}
	const release = holdQuestion(env, questionId, asked);

	const entry = { id: ids.entryId, title: context.title };
	const encoder = new TextEncoder();
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	const writer = writable.getWriter();
	let sawText = false;
	let firstText = () => {};
	const started = new Promise<null>((resolve) => {
		firstText = () => resolve(null);
	});
	const outcome = streamAnswer(
		{ baseUrl: env.ANTHROPIC_API, apiKey: env.ANTHROPIC_API_KEY },
		context,
		(text) => {
			writer.write(encoder.encode(text)).catch(() => {});
			if (!sawText) {
				sawText = true;
				firstText();
			}
		},
	);
	const ended = await Promise.race([started, outcome]);
	if (ended !== null) {
		const name = ended.ok ? "failed" : ended.refusal;
		await release();
		ctx.waitUntil(tellOwner(env, entry, "failed"));
		return refusal(log, name, `Claude's answer ended with no text: ${name}`);
	}

	ctx.waitUntil(
		finish(outcome, env, entry, ids.threadId, questionId, release, writer),
	);
	return new Response(readable, {
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "no-store, no-transform",
			"Content-Encoding": "identity",
		},
	});
}
