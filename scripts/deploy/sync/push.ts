import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readLines, UnloadedLine } from "../../../shared/digest-lines.ts";
import {
	errorCode,
	isJsonObject,
	type JsonObject,
} from "../../../shared/narrow.ts";
import {
	MAX_BODY_BYTES,
	MAX_ENTRIES,
	type PushItem,
	type PushResult,
} from "../../../shared/push-protocol.ts";
import { hasControlCharacter, hasText } from "../../../shared/text.ts";
import { loadedLines } from "../../digests/digests-file.ts";
import {
	parseAnswer,
	requestWithRetry,
	SyncFailure,
	siteBase,
} from "../site-requests.ts";
import { replaceFile } from "./files.ts";

export const PULLED_NAME = "digests.pulled.js";
const EMPTY_BODY_BYTES = Buffer.byteLength(JSON.stringify({ entries: [] }));

export type Outgoing = { item: PushItem; line: number; position: number };

function pulledEntries(pulledText: string | null) {
	const pulled = new Set<string>();
	if (pulledText === null) {
		return pulled;
	}
	for (const line of readLines(pulledText)) {
		const digest = line.digest;
		if (isJsonObject(digest) && Array.isArray(digest.entries)) {
			for (const entry of digest.entries) {
				pulled.add(JSON.stringify(entry));
			}
		}
	}
	return pulled;
}

export function changedEntries(
	text: string,
	pulledText: string | null,
): Outgoing[] {
	const pulled = pulledEntries(pulledText);
	const outgoing: Outgoing[] = [];
	for (const line of loadedLines(text)) {
		// Site validates; send entries as-is
		const date = line.date as string;
		const entries = line.entries;
		for (let k = 0; k < entries.length; k++) {
			const entry = entries[k];
			if (pulled.has(JSON.stringify(entry))) {
				continue;
			}
			outgoing.push({
				item: { date: date, entry: entry as JsonObject },
				line: line.number,
				position: k + 1,
			});
		}
	}
	return outgoing;
}

export function requestsOf(outgoing: Outgoing[]): Outgoing[][] {
	const requests: Outgoing[][] = [];
	let current: Outgoing[] = [];
	let bodyBytes = EMPTY_BODY_BYTES;
	for (const one of outgoing) {
		const itemBytes = Buffer.byteLength(JSON.stringify(one.item));
		// A comma precedes later entries
		let addedBytes = itemBytes;
		if (current.length > 0) {
			addedBytes += 1;
		}
		// New request when full
		const full =
			current.length === MAX_ENTRIES ||
			bodyBytes + addedBytes >= MAX_BODY_BYTES;
		if (current.length > 0 && full) {
			requests.push(current);
			current = [];
			bodyBytes = EMPTY_BODY_BYTES;
			addedBytes = itemBytes;
		}
		current.push(one);
		bodyBytes += addedBytes;
	}
	if (current.length > 0) {
		requests.push(current);
	}
	return requests;
}

function readResults(answer: unknown, count: number): PushResult[] | null {
	if (!isJsonObject(answer) || !Array.isArray(answer.results)) {
		return null;
	}
	const results: unknown[] = answer.results;
	if (results.length !== count) {
		return null;
	}
	for (const result of results) {
		if (!isJsonObject(result)) {
			return null;
		}
		const outcome = result.outcome;
		if (outcome === "added" || outcome === "already there") {
			continue;
		}
		if (outcome === "filled" && Array.isArray(result.fields)) {
			continue;
		}
		if (outcome === "refused" && Array.isArray(result.problems)) {
			continue;
		}
		return null;
	}
	return results as PushResult[];
}

async function sendRequest(
	url: string,
	headers: Record<string, string>,
	request: Outgoing[],
): Promise<PushResult[]> {
	const items: PushItem[] = request.map((one) => one.item);
	const body = JSON.stringify({ entries: items });
	const text = await requestWithRetry(
		url,
		{ method: "POST", headers: headers, body: body },
		"push",
		"the site",
	);
	const results = readResults(parseAnswer(text), request.length);
	if (results === null) {
		throw new SyncFailure(
			"push failed: the site's answer doesn't hold one result per entry",
		);
	}
	return results;
}

function refusedIdPart(entry: unknown) {
	if (isJsonObject(entry) && hasText(entry.id)) {
		if (!hasControlCharacter(entry.id)) {
			return ` ${entry.id}`;
		}
	}
	return "";
}

function readWithPulled(file: string, pulledPath: string) {
	let bytes: Buffer;
	try {
		bytes = readFileSync(file);
	} catch (error) {
		throw new SyncFailure(`can't read ${file} (${errorCode(error)})`);
	}
	let pulledText: string | null = null;
	if (existsSync(pulledPath)) {
		try {
			pulledText = readFileSync(pulledPath, "utf8");
		} catch (error) {
			throw new SyncFailure(`can't read ${pulledPath} (${errorCode(error)})`);
		}
	}
	return { bytes: bytes, pulledText: pulledText };
}

export async function push(
	file: string,
	clientId: string,
	clientSecret: string,
) {
	const pulledPath = join(dirname(file), PULLED_NAME);
	const { bytes, pulledText } = readWithPulled(file, pulledPath);

	// Every line must load first
	let outgoing: Outgoing[];
	try {
		outgoing = changedEntries(bytes.toString("utf8"), pulledText);
	} catch (error) {
		if (error instanceof UnloadedLine) {
			throw new SyncFailure(`line ${error.line} of ${file} ${error.problem}`);
		}
		throw error;
	}

	const base = siteBase();
	const url = `${base}/api/sync/push`;
	const headers = {
		"Content-Type": "application/json",
		"CF-Access-Client-Id": clientId,
		"CF-Access-Client-Secret": clientSecret,
	};
	let added = 0;
	let filled = 0;
	let alreadyThere = 0;
	let refused = 0;
	for (const request of requestsOf(outgoing)) {
		// biome-ignore lint/performance/noAwaitInLoops: requests go one after another so the site stores entries in file order
		const results = await sendRequest(url, headers, request);
		for (let i = 0; i < request.length; i++) {
			const one = request[i];
			const result = results[i];
			if (one === undefined || result === undefined) {
				continue;
			}
			if (result.outcome === "added") {
				added += 1;
				console.log(`added ${result.id}`);
			} else if (result.outcome === "filled") {
				filled += 1;
				console.log(`filled ${result.id} ${result.fields.join(", ")}`);
			} else if (result.outcome === "refused") {
				refused += 1;
				const idPart = refusedIdPart(one.item.entry);
				console.log(
					`refused line ${one.line} entry ${one.position}${idPart}: ${result.problems.join("; ")}`,
				);
			} else {
				alreadyThere += 1;
				console.log(`already there ${result.id}`);
			}
		}
	}
	console.log(
		`added ${added}, filled ${filled}, already there ${alreadyThere}, refused ${refused}`,
	);

	// Refusal keeps the old copy
	if (refused > 0) {
		process.exitCode = 1;
		return;
	}
	replaceFile(pulledPath, bytes);
}
