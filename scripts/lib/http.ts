import { isIP } from "node:net";
import { Agent } from "undici";
import CONSTANTS from "./constants.json" with { type: "json" };
import { fetchProblem } from "./fetch-problem.ts";
import { FetchRefused, publicAddress } from "./public-address.ts";

export const MAX_REDIRECTS = 5;
// curl's limit
const MAX_HEADER_BYTES = 300 * 1024;
const SHARED_HEADERS = ["user-agent", "accept", "accept-encoding"];

export type HttpAnswer = {
	url: string;
	finalUrl: string;
	status: number;
	ok: boolean;
	headers: Headers;
	bytes: Buffer;
	text(): string;
};

export type HttpFailure = {
	url: string;
	finalUrl: string;
	status: number | undefined; // set once an answer began
	problem: string;
	error: unknown;
};

export class BodyTooLarge extends Error {}
export class TooManyRedirects extends Error {}

type HttpOptions = {
	method?: string;
	headers?: Record<string, string>;
	body?: string | null;
	timeoutMs?: number; // default: constants.json requestTimeoutMs
	maxBytes?: number; // default: maxBodyBytes
	userAgent?: string | null; // null sends none
	redirect?: "follow" | "manual";
};

function pinnedTo(address: string): Agent {
	const family = isIP(address);
	return new Agent({
		maxHeaderSize: MAX_HEADER_BYTES,
		connect: {
			lookup: (_host, options, callback) => {
				if (options.all) {
					callback(null, [{ address: address, family: family }]);
				} else {
					callback(null, address, family);
				}
			},
		},
	});
}

function redirectTarget(response: Response, from: string): string | null {
	const location = response.headers.get("location");
	if (response.status < 300 || response.status >= 400 || location === null) {
		return null;
	}
	// Header bytes above ASCII, percent-encoded
	const ascii = location.replace(
		/[\x80-\xff]/g,
		(byte) => `%${byte.charCodeAt(0).toString(16)}`,
	);
	return new URL(ascii, from).href;
}

export function sourceLimit(venue: string): number {
	const limits: Record<string, number> = CONSTANTS.sourceBytes;
	return limits[venue.replace(/\s+\d{4}$/, "")] ?? CONSTANTS.maxBodyBytes;
}

async function readBody(
	response: Response,
	maxBytes: number,
): Promise<Buffer | null> {
	if (Number(response.headers.get("content-length")) > maxBytes) {
		await response.body?.cancel();
		return null;
	}
	const parts: Buffer[] = [];
	let total = 0;
	if (response.body === null) {
		return Buffer.alloc(0);
	}
	for await (const part of response.body) {
		total += part.length;
		if (total > maxBytes) {
			return null;
		}
		parts.push(Buffer.from(part));
	}
	return Buffer.concat(parts);
}

// Null after a 2xx answer
export function answerProblem(answer: HttpAnswer | HttpFailure): string | null {
	if ("problem" in answer) {
		return answer.problem;
	}
	if (!answer.ok) {
		return `answered HTTP ${answer.status}`;
	}
	return null;
}

export async function requestJson(
	url: string,
	options: HttpOptions = {},
): Promise<{ json: unknown } | { problem: string; status?: number }> {
	const answer = await request(url, options);
	if ("problem" in answer) {
		return { problem: answer.problem };
	}
	const problem = answerProblem(answer);
	if (problem !== null) {
		return { problem: problem, status: answer.status };
	}
	try {
		return { json: JSON.parse(answer.text()) };
	} catch {
		return { problem: "answered with something that isn't JSON" };
	}
}

export async function request(
	url: string,
	options: HttpOptions = {},
): Promise<HttpAnswer | HttpFailure> {
	let timeoutMs = CONSTANTS.requestTimeoutMs;
	if (options.timeoutMs !== undefined) {
		timeoutMs = options.timeoutMs;
	}
	let maxBytes = CONSTANTS.maxBodyBytes;
	if (options.maxBytes !== undefined) {
		maxBytes = options.maxBytes;
	}
	const headers: Record<string, string> = {};
	let userAgent: string | null = CONSTANTS.userAgent;
	if (options.userAgent !== undefined) {
		userAgent = options.userAgent;
	}
	if (userAgent !== null) {
		headers["user-agent"] = userAgent;
	}
	Object.assign(headers, options.headers);
	const init: RequestInit = {
		headers: headers,
		signal: AbortSignal.timeout(timeoutMs),
		redirect: "manual",
	};
	if (options.method !== undefined) {
		init.method = options.method;
	}
	if (options.body !== undefined) {
		init.body = options.body;
	}
	let address = url;
	let status: number | undefined;
	const agents: Agent[] = [];
	try {
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			const protocol = new URL(address).protocol;
			if (protocol !== "http:" && protocol !== "https:") {
				throw new FetchRefused(`"${address}" is not http or https`);
			}
			// biome-ignore lint/performance/noAwaitInLoops: each hop's address comes from the answer before it
			const checked = await publicAddress(address);
			const hop: RequestInit = { ...init };
			if (checked !== null) {
				const agent = pinnedTo(checked.address);
				agents.push(agent);
				// Node's fetch takes undici's dispatcher
				Object.assign(hop, { dispatcher: agent });
			}
			const response = await fetch(address, hop);
			const next = redirectTarget(response, address);
			if (options.redirect === "manual" || next === null) {
				status = response.status;
				const bytes = await readBody(response, maxBytes);
				if (bytes === null) {
					return {
						url: url,
						finalUrl: address,
						status: status,
						problem: `sent more than ${maxBytes} bytes`,
						error: new BodyTooLarge(`body over ${maxBytes} bytes`),
					};
				}
				return {
					url: url,
					finalUrl: address,
					status: status,
					ok: response.ok,
					headers: response.headers,
					bytes: bytes,
					text: () => new TextDecoder().decode(bytes),
				};
			}
			await response.body?.cancel();
			const leavesOrigin = new URL(next).origin !== new URL(address).origin;
			if (leavesOrigin) {
				for (const name of Object.keys(headers)) {
					if (!SHARED_HEADERS.includes(name.toLowerCase())) {
						delete headers[name];
					}
				}
			}
			// These hops become bodiless GETs
			if (
				leavesOrigin ||
				response.status === 303 ||
				((response.status === 301 || response.status === 302) &&
					init.method === "POST")
			) {
				init.method = "GET";
				delete init.body;
			}
			address = next;
		}
		return {
			url: url,
			finalUrl: address,
			status: status,
			problem: `was sent through more than ${MAX_REDIRECTS} redirects`,
			error: new TooManyRedirects(`more than ${MAX_REDIRECTS} redirects`),
		};
	} catch (error) {
		if (error instanceof FetchRefused) {
			return {
				url: url,
				finalUrl: address,
				status: status,
				problem: `was refused: ${error.message}`,
				error: error,
			};
		}
		return {
			url: url,
			finalUrl: address,
			status: status,
			problem: fetchProblem(error, timeoutMs),
			error: error,
		};
	} finally {
		await Promise.all(agents.map((agent) => agent.destroy()));
	}
}
