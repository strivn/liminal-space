import { jsonOf, readBody } from "./body.ts";
import { countedDb, type Db } from "./d1.ts";
import type { Env, RequestLog } from "./env.ts";
import type { Handler } from "./routes.ts";

export class BodyProblem extends Error {
	status: 400 | 413;
	constructor(message: string, status: 400 | 413 = 400) {
		super(message);
		this.status = status;
	}
}

export async function readJson(
	request: Request,
	maxBytes: number,
): Promise<unknown> {
	const bytes = await readBody(request, maxBytes);
	if (bytes === null) {
		throw new BodyProblem(`body is larger than ${maxBytes} bytes`, 413);
	}
	try {
		return jsonOf(bytes);
	} catch {
		throw new BodyProblem("body is not JSON");
	}
}

export function refuse(
	log: RequestLog,
	status: number,
	body: string,
	reason: string,
	headers: Record<string, string> = {},
): Response {
	log.reason = reason;
	return new Response(body, { status: status, headers: headers });
}

export function refuseToken(
	log: RequestLog,
	status: 403 | 503,
	reason: string,
): Response {
	return refuse(
		log,
		status,
		status === 503 ? "try again" : "forbidden",
		reason,
	);
}

export function refuseBody(log: RequestLog, problem: BodyProblem): Response {
	if (problem.status === 413) {
		return refuse(log, 413, "too large", problem.message);
	}
	return refuse(log, 400, problem.message, problem.message);
}

export function withMessage(what: string, error: unknown): string {
	return error instanceof Error ? `${what}: ${error.message}` : what;
}

export function tryAgain(
	log: RequestLog,
	what: string,
	error: unknown,
): Response {
	return refuse(log, 503, "try again", withMessage(what, error));
}

export function json(value: unknown, status = 200): Response {
	return Response.json(value, {
		status: status,
		headers: { "Cache-Control": "no-store" },
	});
}

// Answers what `read` finds
export function readRoute(
	failure: string,
	read: (db: Db) => Promise<unknown>,
): Handler {
	return async (_request, env, _ctx, log) => {
		try {
			return json(await read(countedDb(env.DB, log)));
		} catch (error) {
			return tryAgain(log, failure, error);
		}
	};
}

type Change = { body: unknown; db: Db; env: Env; log: RequestLog };

// Hands the JSON body on
export function changeRoute(
	maxBytes: number,
	failure: string,
	change: (given: Change) => Promise<Response>,
): Handler {
	return async (request, env, _ctx, log) => {
		try {
			const body = await readJson(request, maxBytes);
			const db = countedDb(env.DB, log);
			return await change({ body: body, db: db, env: env, log: log });
		} catch (error) {
			if (error instanceof BodyProblem) {
				return refuseBody(log, error);
			}
			return tryAgain(log, failure, error);
		}
	};
}
