import { isJsonObject } from "../../shared/narrow.ts";
import type { OwnerState } from "../../shared/owner-protocol.ts";
import { SITE_ORIGIN } from "../fixtures/worker-in-node.ts";
import type { Answer, Cloud } from "./cloud.ts";
import {
	browserHeaders,
	firstKey,
	OWNER_EMAIL,
	ownerClaims,
	sendToWorker,
	signToken,
	startWorker,
} from "./cloud.ts";

const STATE_PATH = "/liminal-space/api/owner/state";
export const COMMENTS_PATH = "/liminal-space/api/owner/comments";
export const ASK_PATH = "/liminal-space/api/owner/ask";

function siteOriginOf(cloud: Cloud): string {
	if (cloud.siteOrigin !== null) {
		return cloud.siteOrigin;
	}
	return SITE_ORIGIN;
}

export function ownerToken(cloud: Cloud, email?: string): Promise<string> {
	return signToken(firstKey(cloud), ownerClaims(cloud, email || OWNER_EMAIL));
}

export async function ownerHeaders(
	cloud: Cloud,
): Promise<Record<string, string>> {
	return Object.assign(
		{
			"Content-Type": "application/json",
			"X-Liminal": "1",
			Origin: siteOriginOf(cloud),
		},
		browserHeaders(await ownerToken(cloud)),
	);
}

function bodyNote(answer: Answer): string {
	if (answer.body.includes("<html")) {
		return "the local runtime's HTML error page (the Worker threw)";
	}
	return JSON.stringify(answer.body.slice(0, 300));
}

export async function readSiteState(cloud: Cloud): Promise<OwnerState> {
	const headers = browserHeaders(await ownerToken(cloud));
	const answer = await sendToWorker(cloud, "GET", STATE_PATH, headers, null);
	if (answer.status !== 200) {
		throw new Error(
			`reading the site's saved state: GET ${STATE_PATH} answered ${answer.status}, ${bodyNote(answer)}`,
		);
	}
	const parsed: unknown = JSON.parse(answer.body);
	if (
		!isJsonObject(parsed) ||
		!isJsonObject(parsed.read) ||
		!isJsonObject(parsed.tags) ||
		!isJsonObject(parsed.comments)
	) {
		throw new Error(
			`the site's saved state isn't {"read", "tags", "comments"}: ${answer.body.slice(0, 300)}`,
		);
	}
	const state: OwnerState = JSON.parse(answer.body);
	return state;
}

export async function postToSite(
	cloud: Cloud,
	routePath: string,
	body: unknown,
): Promise<Answer> {
	return sendToWorker(
		cloud,
		"POST",
		routePath,
		await ownerHeaders(cloud),
		JSON.stringify(body),
	);
}

export async function openAsk(
	cloud: Cloud,
	body: unknown,
	signal?: AbortSignal,
): Promise<Response> {
	await startWorker(cloud);
	if (cloud.workerUrl === null) {
		throw new Error("the Worker has no URL");
	}
	return fetch(cloud.workerUrl + ASK_PATH, {
		method: "POST",
		headers: await ownerHeaders(cloud),
		body: JSON.stringify(body),
		signal: signal ?? null,
	});
}
