import { MAX_OWNER_BODY_BYTES } from "../../../shared/owner-protocol.ts";
import type { Db } from "../d1.ts";
import { readLogs } from "../logs.ts";
import { removePushSubscription, savePushSubscription } from "../notify.ts";
import { changeRoute, json, readRoute } from "../respond.ts";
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

const FAILURE = "owner change failed";

export const answerOwnerLogs = readRoute("logs read failed", readLogs);
export const answerOwnerState = readRoute("state read failed", readState);
export const answerOwnerSelected = readRoute(
	"selected read failed",
	readSelected,
);

function ownerChange<T>(
	changeOf: (body: unknown) => T,
	save: (db: Db, change: T) => Promise<unknown>,
) {
	return changeRoute(MAX_OWNER_BODY_BYTES, FAILURE, async ({ body, db }) => {
		await save(db, changeOf(body));
		return json({});
	});
}

export const answerTakeaway = ownerChange(takeawayChangeOf, saveTakeaway);
export const answerRead = ownerChange(readChangeOf, saveRead);
export const answerTags = ownerChange(tagsChangeOf, saveTags);
export const answerFeedback = ownerChange(feedbackChangeOf, saveFeedback);
export const answerStandout = ownerChange(standoutChangeOf, saveStandout);
export const answerComments = ownerChange(commentsChangeOf, saveComments);

export const answerPushSubscription = changeRoute(
	MAX_OWNER_BODY_BYTES,
	FAILURE,
	({ body, env }) => savePushSubscription(body, env),
);
export const answerPushRemoval = changeRoute(
	MAX_OWNER_BODY_BYTES,
	FAILURE,
	({ body, env }) => removePushSubscription(body, env),
);
