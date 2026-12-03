import { jsonOf, readBody } from "./body.ts";
import type { RequestLog } from "./env.ts";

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
	let body = "forbidden";
	if (status === 503) {
		body = "try again";
	}
	return refuse(log, status, body, reason);
}

export function refuseBody(log: RequestLog, problem: BodyProblem): Response {
	if (problem.status === 413) {
		return refuse(log, 413, "too large", problem.message);
	}
	return refuse(log, 400, problem.message, problem.message);
}

export function tryAgain(
	log: RequestLog,
	what: string,
	error: unknown,
): Response {
	let reason = what;
	if (error instanceof Error) {
		reason = `${what}: ${error.message}`;
	}
	return refuse(log, 503, "try again", reason);
}

export function json(value: unknown, status = 200): Response {
	return Response.json(value, {
		status: status,
		headers: { "Cache-Control": "no-store" },
	});
}
