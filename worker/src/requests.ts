import {
	type AddItemResult,
	type AddKind,
	type AddPayload,
	type AddRequest,
	MAX_QUEUED_REQUESTS,
	MAX_REQUEST_UPDATE_BYTES,
	type QueuedAnswer,
	type RequestUpdate,
} from "../../shared/connector-protocol.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { counter, countOne, type QueryCost, runBatch } from "./d1.ts";
import type { Env, RequestLog } from "./env.ts";
import {
	BodyProblem,
	json,
	readJson,
	refuse,
	refuseBody,
	tryAgain,
} from "./respond.ts";
import { dispatchWorkflow } from "./schedule.ts";

const INSERT_IF_ROOM =
	"INSERT INTO add_requests (id, kind, payload, status, created) " +
	"SELECT ?1, ?2, ?3, 'queued', ?4 " +
	"WHERE (SELECT COUNT(*) FROM add_requests WHERE status = 'queued') < ?5";
const SELECT_QUEUED =
	"SELECT id, kind, payload FROM add_requests WHERE status IN ('queued', 'running') ORDER BY created, rowid";
const SELECT_RECENT =
	"SELECT id, kind, payload, status, created, finished, result FROM add_requests ORDER BY created DESC, rowid DESC LIMIT ?1";
const SELECT_ANY_WAITING =
	"SELECT id FROM add_requests WHERE status = 'queued' OR (status = 'running' AND created < ?1) LIMIT 1";
const MARK_RUNNING =
	"UPDATE add_requests SET status = ?2 WHERE id = ?1 AND status IN ('queued', 'running')";
const DELETE_OLD_FINISHED =
	"DELETE FROM add_requests WHERE status IN ('done', 'failed') AND finished < ?1";
const MARK_FINISHED =
	"UPDATE add_requests SET status = ?2, finished = ?3, result = ?4 WHERE id = ?1";

const STUCK_AFTER_MS = 30 * 60 * 1000;
const KEEP_FINISHED_MS = 30 * 24 * 60 * 60 * 1000;

export class QueueFull extends Error {}

const OUTCOMES: unknown[] = ["added", "already there", "failed"];

function itemResultOf(value: unknown): AddItemResult {
	if (!isJsonObject(value)) {
		throw new BodyProblem("a result item is not an object");
	}
	if (typeof value.id !== "string") {
		throw new BodyProblem("a result item's id must be text");
	}
	if (!OUTCOMES.includes(value.outcome)) {
		throw new BodyProblem(
			'a result item\'s outcome must be "added", "already there" or "failed"',
		);
	}
	const item: AddItemResult = {
		id: value.id,
		outcome: value.outcome as AddItemResult["outcome"],
	};
	if (value.reason !== undefined) {
		if (typeof value.reason !== "string") {
			throw new BodyProblem("a result item's reason must be text");
		}
		item.reason = value.reason;
	}
	return item;
}

function requestUpdateOf(body: unknown): RequestUpdate {
	if (!isJsonObject(body)) {
		throw new BodyProblem("body is not an object");
	}
	const id = body.id;
	const status = body.status;
	if (typeof id !== "string" || id === "") {
		throw new BodyProblem("id must be a request id");
	}
	if (status !== "running" && status !== "done" && status !== "failed") {
		throw new BodyProblem('status must be "running", "done" or "failed"');
	}
	const change: RequestUpdate = { id: id, status: status };
	if (body.result === undefined) {
		return change;
	}
	const result = body.result;
	if (!isJsonObject(result) || !Array.isArray(result.items)) {
		throw new BodyProblem('result must hold a list of "items"');
	}
	const items: AddItemResult[] = [];
	for (const item of result.items) {
		items.push(itemResultOf(item));
	}
	change.result = { items: items };
	return change;
}

function parsedColumn(value: unknown): unknown {
	if (typeof value !== "string") {
		return null;
	}
	return JSON.parse(value);
}

export async function enqueue(
	db: D1Database,
	kind: AddKind,
	payload: AddPayload,
	count: (cost: QueryCost) => void,
): Promise<AddRequest> {
	const request: AddRequest = {
		id: crypto.randomUUID(),
		kind: kind,
		payload: payload,
		status: "queued",
		created: new Date().toISOString(),
		finished: null,
		result: null,
	};
	const keptSince = new Date(Date.now() - KEEP_FINISHED_MS).toISOString();
	const [saved] = await runBatch(
		db,
		[
			db
				.prepare(INSERT_IF_ROOM)
				.bind(
					request.id,
					kind,
					JSON.stringify(payload),
					request.created,
					MAX_QUEUED_REQUESTS,
				),
			db.prepare(DELETE_OLD_FINISHED).bind(keptSince),
		],
		count,
	);
	if (saved?.meta.changes === 0) {
		throw new QueueFull(`${MAX_QUEUED_REQUESTS} requests are already waiting`);
	}
	return request;
}

export async function queued(
	db: D1Database,
	count: (cost: QueryCost) => void,
): Promise<QueuedAnswer> {
	const answer = await countOne(db.prepare(SELECT_QUEUED).all(), count);
	const list: QueuedAnswer["requests"] = [];
	for (const row of answer.results) {
		list.push({
			id: String(row.id),
			kind: row.kind as AddKind,
			payload: parsedColumn(row.payload) as AddPayload,
		});
	}
	return { requests: list };
}

export async function recent(
	db: D1Database,
	limit: number,
	count: (cost: QueryCost) => void,
): Promise<AddRequest[]> {
	const answer = await countOne(
		db.prepare(SELECT_RECENT).bind(limit).all(),
		count,
	);
	return answer.results.map((row) => ({
		id: String(row.id),
		kind: row.kind as AddKind,
		payload: parsedColumn(row.payload) as AddPayload,
		status: row.status as AddRequest["status"],
		created: String(row.created),
		finished: row.finished === null ? null : String(row.finished),
		result: parsedColumn(row.result) as AddRequest["result"],
	}));
}

async function anyWaiting(
	db: D1Database,
	count: (cost: QueryCost) => void,
): Promise<boolean> {
	const startedBefore = new Date(Date.now() - STUCK_AFTER_MS).toISOString();
	const waiting = await countOne(
		db.prepare(SELECT_ANY_WAITING).bind(startedBefore).all(),
		count,
	);
	return waiting.results.length > 0;
}

export async function update(
	db: D1Database,
	change: RequestUpdate,
	count: (cost: QueryCost) => void,
): Promise<boolean> {
	let statement: D1PreparedStatement;
	if (change.status === "running") {
		statement = db.prepare(MARK_RUNNING).bind(change.id, change.status);
	} else {
		let result: string | null = null;
		if (change.result !== undefined) {
			result = JSON.stringify(change.result);
		}
		statement = db
			.prepare(MARK_FINISHED)
			.bind(change.id, change.status, new Date().toISOString(), result);
	}
	const answer = await countOne(statement.all(), count);
	return answer.meta.changes > 0;
}

type RetryLog = {
	cron: string;
	queued: boolean;
	status: number;
	reason?: string;
	queries: number;
	rowsRead: number;
};

export async function retryAdds(cron: string, env: Env): Promise<void> {
	const log: RetryLog = {
		cron: cron,
		queued: false,
		status: 0,
		queries: 0,
		rowsRead: 0,
	};
	const count = (cost: QueryCost) => {
		log.queries += 1;
		log.rowsRead += cost.rowsRead;
	};
	try {
		log.queued = await anyWaiting(env.DB, count);
	} catch (error) {
		log.reason = "the queue couldn't be read";
		if (error instanceof Error) {
			log.reason += `: ${error.message}`;
		}
	}
	if (log.queued) {
		const dispatch = await dispatchWorkflow(env, "add.yml", "add.yml");
		log.status = dispatch.status;
		if (dispatch.reason !== undefined) {
			log.reason = dispatch.reason;
		}
	}
	console.log(JSON.stringify(log));
}

export async function answerQueued(
	_request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	try {
		return json(await queued(env.DB, counter(log)));
	} catch (error) {
		return tryAgain(log, "queue read failed", error);
	}
}

export async function answerRequestUpdate(
	request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	let body: unknown;
	try {
		body = await readJson(request, MAX_REQUEST_UPDATE_BYTES);
	} catch (error) {
		if (!(error instanceof BodyProblem)) {
			throw error;
		}
		return refuseBody(log, error);
	}
	try {
		const found = await update(env.DB, requestUpdateOf(body), counter(log));
		if (!found) {
			return refuse(log, 404, "no such request", "no such request");
		}
		return json({});
	} catch (error) {
		if (error instanceof BodyProblem) {
			return refuseBody(log, error);
		}
		return tryAgain(log, "request update failed", error);
	}
}
