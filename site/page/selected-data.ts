import { isDay } from "../../shared/entry-checks.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { entryProblems } from "./check.ts";
import { fetchJson } from "./data.ts";
import type { MarkedPaper } from "./selected-view.ts";
import type { Entry } from "./types.ts";

// Null means not loaded
export async function fetchMarkedPapers(
	address: string,
): Promise<MarkedPaper[] | null> {
	const answer = await fetchJson(address);
	const json = answer.json;
	if (
		answer.status !== 200 ||
		!isJsonObject(json) ||
		!Array.isArray(json.papers)
	)
		return null;
	const papers: MarkedPaper[] = [];
	const listed: unknown[] = json.papers;
	for (const paper of listed) {
		if (
			!isJsonObject(paper) ||
			!isDay(paper.date) ||
			typeof paper.note !== "string" ||
			entryProblems(paper.entry).length > 0
		) {
			console.warn("A marked paper can't be shown:", paper);
			continue;
		}
		papers.push({
			entry: paper.entry as Entry,
			date: paper.date,
			note: paper.note,
		});
	}
	return papers;
}
