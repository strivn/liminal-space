import { setTimeout as pause } from "node:timers/promises";
import { request } from "../lib/http.ts";

const DEFAULT_URL = "https://ivan.wiryadi.com/liminal-space";
// 6 tries, 31 seconds total
const RETRY_WAITS = [1, 2, 4, 8, 16];
const SECOND_MS = Number(process.env.SYNC_RETRY_SECOND_MS) || 1000;
const REQUEST_TIMEOUT_MS = 60_000;

export class SyncFailure extends Error {}

export function siteBase() {
	return (process.env.LIMINAL_URL || DEFAULT_URL).replace(/\/+$/, "");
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
