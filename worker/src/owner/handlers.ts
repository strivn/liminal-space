import { MAX_OWNER_BODY_BYTES } from "../../../shared/owner-protocol.ts";
import { counter } from "../d1.ts";
import type { Env, RequestLog } from "../env.ts";
import { readLogs } from "../logs.ts";
import {
	answerPushKey,
	removePushSubscription,
	savePushSubscription,
} from "../notify.ts";
import {
	BodyProblem,
	json,
	readJson,
	refuseBody,
	tryAgain,
} from "../respond.ts";
import type { Handler } from "../routes.ts";
import {
	commentsChangeOf,
	feedbackChangeOf,
	readChangeOf,
	standoutChangeOf,
	tagsChangeOf,
	takeawayChangeOf,
} from "./checks.ts";
import { readSelected, readState } from "./notes.ts";
import {
	saveComments,
	saveFeedback,
	saveRead,
	saveStandout,
	saveTags,
	saveTakeaway,
} from "./store.ts";

export async function answerOwnerLogs(
	_request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	try {
		return json(await readLogs(env.DB, counter(log)));
	} catch (error) {
		return tryAgain(log, "logs read failed", error);
	}
}

export async function answerOwnerState(
	_request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	try {
		return json(await readState(env.DB, counter(log)));
	} catch (error) {
		return tryAgain(log, "state read failed", error);
	}
}

export async function answerOwnerSelected(
	_request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	try {
		return json(await readSelected(env.DB, counter(log)));
	} catch (error) {
		return tryAgain(log, "selected read failed", error);
	}
}

export function answerOwnerPushKey(_request: Request, env: Env): Response {
	return answerPushKey(env);
}

function ownerChange(
	change: (body: unknown, env: Env, log: RequestLog) => Promise<Response>,
): Handler {
	return async (request, env, _ctx, log) => {
		let body: unknown;
		try {
			body = await readJson(request, MAX_OWNER_BODY_BYTES);
		} catch (error) {
			if (!(error instanceof BodyProblem)) {
				throw error;
			}
			return refuseBody(log, error);
		}
		try {
			return await change(body, env, log);
		} catch (error) {
			if (error instanceof BodyProblem) {
				return refuseBody(log, error);
			}
			return tryAgain(log, "owner change failed", error);
		}
	};
}

export const answerTakeaway = ownerChange(async (body, env, log) => {
	await saveTakeaway(env.DB, takeawayChangeOf(body), counter(log));
	return json({});
});

export const answerRead = ownerChange(async (body, env, log) => {
	await saveRead(env.DB, readChangeOf(body), counter(log));
	return json({});
});

export const answerTags = ownerChange(async (body, env, log) => {
	await saveTags(env.DB, tagsChangeOf(body), counter(log));
	return json({});
});

export const answerFeedback = ownerChange(async (body, env, log) => {
	await saveFeedback(env.DB, feedbackChangeOf(body), counter(log));
	return json({});
});

export const answerStandout = ownerChange(async (body, env, log) => {
	await saveStandout(env.DB, standoutChangeOf(body), counter(log));
	return json({});
});

export const answerComments = ownerChange(async (body, env, log) => {
	await saveComments(env.DB, commentsChangeOf(body), counter(log));
	return json({});
});

function pushChange(
	change: (body: unknown, env: Env) => Promise<Response>,
): Handler {
	return ownerChange(async (body, env, log) => {
		const answer = await change(body, env);
		if (answer.status === 400) {
			log.reason = await answer.clone().text();
		}
		return answer;
	});
}

export const answerPushSubscription = pushChange(savePushSubscription);
export const answerPushRemoval = pushChange(removePushSubscription);
