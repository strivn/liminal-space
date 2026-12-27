import { setTimeout as pause } from "node:timers/promises";
import { request } from "../lib/http.ts";

const DEFAULT_URL = "https://ivan.wiryadi.com/liminal-space";
// 6 tries, 31 seconds total
const RETRY_WAITS = [1, 2, 4, 8, 16];
const SECOND_MS = Number(process.env.SYNC_RETRY_SECOND_MS) || 1000;
const REQUEST_TIMEOUT_MS = 60_000;
const BATCH_CONCURRENCY = 8;

export class SyncFailure extends Error {}

export function syncHeaders(): Record<string, string> {
	const clientId = process.env.ACCESS_SYNC_ID;
	const clientSecret = process.env.ACCESS_SYNC_SECRET;
	if (!clientId || !clientSecret) {
		throw new SyncFailure(
			"ACCESS_SYNC_ID and ACCESS_SYNC_SECRET must both be set",
		);
	}
	return {
		"Content-Type": "application/json",
		"CF-Access-Client-Id": clientId,
		"CF-Access-Client-Secret": clientSecret,
	};
}

// A body means POST
export function askSite(
	command: string,
	path: string,
	headers: Record<string, string> = {},
	body: string | null = null,
): Promise<string> {
	const base = (process.env.LIMINAL_URL || DEFAULT_URL).replace(/\/+$/, "");
	return requestWithRetry(
		`${base}/${path}`,
		{ method: body === null ? "GET" : "POST", headers: headers, body: body },
		command,
		"the site",
	);
}

export async function requestWithRetry(
	url: string,
	init: {
		method: string;
		headers: Record<string, string>;
		body: string | null;
	},
	command: string,
	who: string,
): Promise<string> {
	for (let attempt = 0; ; attempt++) {
		let status = 0;
		let text = "";
		// A redirect counts as failure
		// biome-ignore lint/performance/noAwaitInLoops: each try waits for the one before it to fail
		const answer = await request(url, {
			method: init.method,
			headers: init.headers,
			body: init.body,
			userAgent: null,
			redirect: "manual",
			timeoutMs: REQUEST_TIMEOUT_MS,
		});
		// No answer stays status 0
		if (!("problem" in answer)) {
			text = answer.text();
			status = answer.status;
		}
		if (status >= 200 && status < 300) {
			return text;
		}
		if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
			throw new SyncFailure(`${command} failed: ${who} answered ${status}`);
		}

		let problem = `${who} answered ${status}`;
		let failure = `${who} answered ${status} six times`;
		if (status === 0) {
			problem = "couldn't connect";
			failure = `couldn't connect to ${who} six times`;
		}
		const wait = RETRY_WAITS[attempt];
		if (wait === undefined) {
			throw new SyncFailure(`${command} failed: ${failure}`);
		}
		console.log(`${problem}; trying again in ${wait} s`);
		await pause(wait * SECOND_MS);
	}
}

export async function mapInBatches<T, R>(
	items: readonly T[],
	run: (item: T) => Promise<R>,
): Promise<R[]> {
	const results: R[] = [];
	for (let k = 0; k < items.length; k += BATCH_CONCURRENCY) {
		const batch = items.slice(k, k + BATCH_CONCURRENCY);
		// biome-ignore lint/performance/noAwaitInLoops: bounded batches cap concurrent requests
		const fetched = await Promise.all(batch.map(run));
		results.push(...fetched);
	}
	return results;
}

export function parseAnswer(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}
