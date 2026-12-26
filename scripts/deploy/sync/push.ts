import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { readLines, UnloadedLine } from "../../../shared/digest-lines.ts";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import {
	MAX_BODY_BYTES,
	MAX_ENTRIES,
	type PushItem,
	type PushResult,
} from "../../../shared/push-protocol.ts";
import { hasControlCharacter, hasText } from "../../../shared/text.ts";
import { loadedLines } from "../../digests/digests-file.ts";
import {
	askSite,
	parseAnswer,
	SyncFailure,
	syncHeaders,
} from "../site-requests.ts";
import { readFile, replaceFile } from "./files.ts";

export const PULLED_NAME = "digests.pulled.js";
const EMPTY_BODY_BYTES = Buffer.byteLength(JSON.stringify({ entries: [] }));

export type Outgoing = { item: PushItem; line: number; position: number };

function pulledEntries(pulledText: string | null) {
	const pulled = new Set<string>();
	for (const { digest } of readLines(pulledText ?? "")) {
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
		for (const [k, entry] of line.entries.entries()) {
			if (!pulled.has(JSON.stringify(entry))) {
				outgoing.push({
					// Site validates; send entries as-is
					item: { date: line.date as string, entry: entry as JsonObject },
					line: line.number,
					position: k + 1,
				});
			}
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
	headers: Record<string, string>,
	request: Outgoing[],
): Promise<PushResult[]> {
	const body = JSON.stringify({ entries: request.map((one) => one.item) });
	const text = await askSite("push", "api/sync/push", headers, body);
	const results = readResults(parseAnswer(text), request.length);
	if (results === null) {
		throw new SyncFailure(
			"push failed: the site's answer doesn't hold one result per entry",
		);
	}
	return results;
}

function refusedIdPart(entry: unknown) {
	if (
		isJsonObject(entry) &&
		hasText(entry.id) &&
		!hasControlCharacter(entry.id)
	) {
		return ` ${entry.id}`;
	}
	return "";
}

export async function push(file: string): Promise<void> {
	const headers = syncHeaders();
	const pulledPath = join(dirname(file), PULLED_NAME);
	const bytes = readFile(file);
	const pulledText = existsSync(pulledPath)
		? readFile(pulledPath).toString("utf8")
		: null;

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

	const counts = { added: 0, filled: 0, "already there": 0, refused: 0 };
	for (const request of requestsOf(outgoing)) {
		// biome-ignore lint/performance/noAwaitInLoops: requests go one after another so the site stores entries in file order
		const results = await sendRequest(headers, request);
		for (const [i, one] of request.entries()) {
			const result = results[i];
			if (result === undefined) {
				continue;
			}
			counts[result.outcome] += 1;
			if (result.outcome === "filled") {
				console.log(`filled ${result.id} ${result.fields.join(", ")}`);
			} else if (result.outcome === "refused") {
				const idPart = refusedIdPart(one.item.entry);
				console.log(
					`refused line ${one.line} entry ${one.position}${idPart}: ${result.problems.join("; ")}`,
				);
			} else {
				console.log(`${result.outcome} ${result.id}`);
			}
		}
	}
	console.log(
		`added ${counts.added}, filled ${counts.filled}, already there ${counts["already there"]}, refused ${counts.refused}`,
	);

	// Refusal keeps the old copy
	if (counts.refused > 0) {
		process.exitCode = 1;
		return;
	}
	replaceFile(pulledPath, bytes);
}
