import { normalizeId } from "../../../shared/arxiv-id.ts";
import { isJsonObject } from "../../../shared/narrow.ts";
import { daysBefore } from "../../lib/run-date.ts";
import type { Paper } from "../arxiv/api.ts";
import { apiFailed, parseFeed, whatHappened } from "../arxiv/api.ts";
import type { Lookup, Run } from "../arxiv/search.ts";
import {
	ARXIV_API,
	askArxiv,
	PAGE_SIZE,
	readCandidates,
	stopArxiv,
} from "../arxiv/search.ts";
import type { Topic } from "./interests.ts";
import { topicQuery } from "./interests.ts";
import type { Pool, PoolRecord, TopicResult } from "./pool.ts";
import { addToPool, jevTopic, namesListedVenue } from "./pool.ts";

export const SEARCH_DAYS = 60;

export function keptTopic(result: TopicResult): Record<string, unknown> {
	return { ...result, today: [...result.today], candidates: [] };
}

export function keptTopics(value: unknown): TopicResult[] | null {
	if (!Array.isArray(value)) {
		return null;
	}
	const results: TopicResult[] = [];
	for (const item of value) {
		if (
			!isJsonObject(item) ||
			typeof item.topic !== "number" ||
			typeof item.found !== "number" ||
			typeof item.alreadyIn !== "number" ||
			typeof item.earlier !== "number" ||
			typeof item.listed !== "number" ||
			typeof item.huggingFace !== "number" ||
			!(item.notSearched === null || typeof item.notSearched === "string") ||
			!Array.isArray(item.today) ||
			!item.today.every((id) => typeof id === "string")
		) {
			return null;
		}
		results.push({
			topic: item.topic,
			found: item.found,
			alreadyIn: item.alreadyIn,
			today: new Set(item.today as string[]),
			candidates: [],
			earlier: item.earlier,
			listed: item.listed,
			huggingFace: item.huggingFace,
			notSearched: item.notSearched,
		});
	}
	return results;
}

export function keptStrings(value: unknown): string[] | null {
	if (
		!Array.isArray(value) ||
		!value.every((item) => typeof item === "string")
	) {
		return null;
	}
	return value;
}

export async function fillAbstracts(
	lookups: Record<string, Lookup>,
	run: Run,
): Promise<void> {
	const missing = Object.values(lookups).filter(
		(kept) => kept.id && kept.abstract === undefined,
	);
	for (let at = 0; at < missing.length && !run.arxivStopped; at += PAGE_SIZE) {
		const batch = missing.slice(at, at + PAGE_SIZE);
		const ids = batch.map((kept) => normalizeId(String(kept.id)));
		// biome-ignore lint/performance/noAwaitInLoops: arXiv asks for one request at a time; askArxiv paces them
		const answer = await askArxiv(
			`${ARXIV_API}?id_list=${ids.join(",")}&max_results=${PAGE_SIZE}`,
		);
		if (apiFailed(answer) || !answer.ok) {
			stopArxiv(run, answer);
			return;
		}
		const byId: Record<string, Paper> = {};
		for (const paper of parseFeed(answer.body)) {
			byId[normalizeId(paper.id)] = paper;
		}
		for (const kept of batch) {
			const paper = byId[normalizeId(String(kept.id))];
			if (paper !== undefined) {
				kept.title = paper.title;
				kept.authors = paper.authors;
				kept.abstract = paper.abstract || "";
			}
		}
	}
}

export async function searchTopic(
	topic: Topic,
	start: string,
	end: string,
	day: string,
	inDigests: Set<string>,
	pool: Pool,
	run: Run,
): Promise<TopicResult> {
	const result: TopicResult = {
		topic: topic.topic,
		found: 0,
		alreadyIn: 0,
		today: new Set<string>(),
		candidates: [],
		earlier: 0,
		listed: 0,
		huggingFace: 0,
		notSearched: null,
	};
	if (run.arxivStopped) {
		result.notSearched = "no more arXiv requests in this run";
	} else {
		const read = await readCandidates(
			topicQuery(topic.phrases, start, end),
			"submittedDate",
			PAGE_SIZE,
			inDigests,
			askArxiv,
		);
		const answer = read.stoppedBy;
		if (answer !== null) {
			// 400 means a bad query
			if (answer.status === 400) {
				console.error(
					`search.ts: arXiv rejected topic ${topic.topic}'s query (${answer.url})`,
				);
				run.failed = true;
				if (read.found === null) {
					result.notSearched = "arXiv rejected its query";
				}
			} else {
				stopArxiv(run, answer);
				if (read.found === null) {
					result.notSearched = `arXiv API ${whatHappened(answer, "an arXiv feed")}`;
				}
			}
		}
		result.found = read.found || 0;
		result.alreadyIn = read.alreadyIn;
		addToPool(pool, read.unused, topic.topic, day);
		for (const paper of read.unused) {
			result.today.add(normalizeId(paper.id));
		}
	}
	return result;
}

export function topicCandidates(
	result: TopicResult,
	pool: Pool,
	day: string,
	venues: string[],
): void {
	const oldest = daysBefore(day, SEARCH_DAYS);
	const fromHuggingFace = (record: PoolRecord) =>
		!record.topics.includes(result.topic) &&
		record.huggingFace !== undefined &&
		jevTopic(record.topicProbabilities) === result.topic;
	const candidates = Object.values(pool).filter(
		(record) =>
			(record.topics.includes(result.topic) || fromHuggingFace(record)) &&
			record.published <= day &&
			(record.published >= oldest || record.listed !== undefined),
	);
	candidates.sort((a, b) => b.published.localeCompare(a.published));
	const ordered = (group: PoolRecord[]) => {
		const unscored = group.filter((record) => record.weighted === undefined);
		const scored = group.filter((record) => record.weighted !== undefined);
		scored.sort(
			(a, b) =>
				(b.weighted || 0) - (a.weighted || 0) ||
				(b.confidence || 0) - (a.confidence || 0),
		);
		return unscored.concat(scored);
	};
	const atListed = (record: PoolRecord) =>
		record.listed !== undefined ||
		(record.note !== null && namesListedVenue(record.note, venues));
	const first = candidates.filter((record) => atListed(record));
	const others = candidates.filter((record) => !atListed(record));
	result.candidates = ordered(first).concat(ordered(others));
	result.listed = candidates.filter(
		(record) => record.listed !== undefined,
	).length;
	result.huggingFace = candidates.filter(fromHuggingFace).length;
	result.earlier = candidates.filter(
		(record) =>
			!result.today.has(record.id) &&
			record.listed === undefined &&
			!fromHuggingFace(record),
	).length;
}
