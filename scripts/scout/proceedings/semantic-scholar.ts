// Semantic Scholar abstract by DOI
import { setTimeout as sleep } from "node:timers/promises";
import { cleanText } from "../../../shared/clean-text.ts";
import { FIELD_CAPS } from "../../../shared/entry-checks.ts";
import { isJsonObject } from "../../../shared/narrow.ts";
import { cutAtWord } from "../../../shared/text.ts";
import { request } from "../../lib/http.ts";
import { doiPath } from "./sites.ts";

const SEMANTIC_SCHOLAR_API =
	process.env.SEMANTIC_SCHOLAR_API ||
	"https://api.semanticscholar.org/graph/v1";
// Backoff: 5, 10, 20 s
const RETRIES = 3;
const RETRY_MS = Number(process.env.SEMANTIC_SCHOLAR_RETRY_MS || 5000);

type AbstractAnswer =
	| { abstract: string }
	| { missing: "no key" | "not found" | "no abstract" }
	| { problem: string };

// Key never follows redirects
export async function semanticScholarAbstract(
	doi: string,
	key: string | undefined,
): Promise<AbstractAnswer> {
	if (!key) {
		return { missing: "no key" };
	}
	const path = doiPath(doi);
	if (path === null) {
		return { missing: "not found" };
	}
	const url = `${SEMANTIC_SCHOLAR_API}/paper/DOI:${path}?fields=abstract`;
	let response = await request(url, { headers: { "x-api-key": key } });
	for (let retry = 0; retry < RETRIES; retry++) {
		if ("problem" in response || response.status !== 429) {
			break;
		}
		// biome-ignore lint/performance/noAwaitInLoops: each retry waits out the one before
		await sleep(RETRY_MS * 2 ** retry);
		response = await request(url, { headers: { "x-api-key": key } });
	}
	if ("problem" in response) {
		return { problem: `${response.problem} (${url})` };
	}
	if (response.status === 404) {
		return { missing: "not found" };
	}
	if (!response.ok) {
		return { problem: `answered HTTP ${response.status} (${url})` };
	}
	let answer: unknown;
	try {
		answer = JSON.parse(response.text());
	} catch {
		return { problem: `answered with something that isn't JSON (${url})` };
	}
	if (!isJsonObject(answer) || typeof answer.abstract !== "string") {
		return { missing: "no abstract" };
	}
	const abstract = cleanText(answer.abstract, "markup");
	if (abstract === "") {
		return { missing: "no abstract" };
	}
	return { abstract: cutAtWord(abstract, FIELD_CAPS.abstract) };
}
