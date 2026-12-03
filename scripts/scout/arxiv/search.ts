// arXiv searches and title lookups
import { setTimeout as pause } from "node:timers/promises";
import { normalizeId } from "../../../shared/arxiv-id.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { cut } from "../plan/interests.ts";
import { writeKept } from "../plan/kept.ts";
import {
	normaliseTitle,
	titleSearchText,
	titlesMatch,
	wordsQuery,
} from "../plan/title-match.ts";
import type { ArxivAnswer, Paper } from "./api.ts";
import { apiFailed, arxivRequest, parseFeed, whatHappened } from "./api.ts";

export const ARXIV_API = process.env.ARXIV_API || CONSTANTS.arxivApi;
export const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const PAGE_SIZE = 100;
const LIST_LINES = 8;
export const TITLE_CHARS = 100;
const LOOKUPS_PER_RUN = 60;
export const NOT_ON_ARXIV_KEPT_DAYS = 30;

export type ListTitle = string | string[];
export type Run = { failed: boolean; arxivStopped: boolean };
export type ReadList = {
	venue: string;
	url: string;
	published: string | null;
	titles: ListTitle[];
	copyKept: string | null;
	problem: string | null;
	matching: string[][];
};
export type Lookup = {
	id: string | null;
	arxivDate: string | null;
	checked: string;
	title?: string;
	authors?: string[];
	abstract?: string;
};
type FoundPaper = { name: string; id: string; arxivDate: string };

function totalResults(xml: string, fallback: number) {
	const match = xml.match(/<opensearch:totalResults[^>]*>\s*(\d+)\s*</);
	if (match === null) {
		return fallback;
	}
	return Number(match[1]);
}

const RETRY_WAITS_MINUTES = [1, 2, 4, 8];
const MINUTE_MS = Number(process.env.ARXIV_RETRY_MINUTE_MS) || 60 * 1000;

export async function askArxiv(url: string): Promise<ArxivAnswer> {
	let answer = await arxivRequest(url);
	for (const [index, minutes] of RETRY_WAITS_MINUTES.entries()) {
		if (!apiFailed(answer)) {
			return answer;
		}
		let wait = `${minutes} minutes`;
		if (minutes === 1) {
			wait = "1 minute";
		}
		console.error(
			`search.ts: arXiv API ${whatHappened(answer, "an arXiv feed")} (${answer.url}); ` +
				`retry ${index + 1} of ${RETRY_WAITS_MINUTES.length} in ${wait}`,
		);
		// biome-ignore lint/performance/noAwaitInLoops: each retry waits for the answer to the one before
		await pause(minutes * MINUTE_MS);
		answer = await arxivRequest(url);
	}
	return answer;
}

export function stopArxiv(run: Run, answer: ArxivAnswer): void {
	run.arxivStopped = true;
	run.failed = true;
	let retried = "";
	if (apiFailed(answer)) {
		retried = `arXiv refused the search after ${RETRY_WAITS_MINUTES.length} retries: `;
	}
	console.error(
		`search.ts: ${retried}arXiv API ${whatHappened(answer, "an arXiv feed")} (${answer.url}); ` +
			"no more arXiv requests in this run",
	);
}

type Candidates = {
	found: number | null;
	alreadyIn: number;
	unused: Paper[];
	stoppedBy: ArxivAnswer | null;
};

export async function readCandidates(
	query: string,
	sortBy: string,
	wanted: number,
	inDigests: Set<string>,
	request: (url: string) => Promise<ArxivAnswer>,
): Promise<Candidates> {
	const result: Candidates = {
		found: null,
		alreadyIn: 0,
		unused: [],
		stoppedBy: null,
	};
	let offset = 0;
	while (true) {
		const url =
			`${ARXIV_API}?search_query=${encodeURIComponent(query)}&sortBy=${sortBy}&sortOrder=descending` +
			`&max_results=${PAGE_SIZE}&start=${offset}`;
		// biome-ignore lint/performance/noAwaitInLoops: each page's offset follows from arXiv's answer to the page before
		const answer = await request(url);
		if (answer.status === 400 || apiFailed(answer) || !answer.ok) {
			result.stoppedBy = answer;
			return result;
		}
		const papers = parseFeed(answer.body);
		if (result.found === null) {
			result.found = totalResults(answer.body, papers.length);
		}
		for (const paper of papers) {
			if (inDigests.has(normalizeId(paper.id))) {
				result.alreadyIn += 1;
			} else {
				result.unused.push(paper);
			}
		}
		offset += papers.length;
		// Empty page ends the reading
		if (
			result.unused.length >= wanted ||
			papers.length === 0 ||
			offset >= result.found
		) {
			return result;
		}
	}
}

export function daysBetween(earlier: string, later: string): number {
	return Math.round((Date.parse(later) - Date.parse(earlier)) / DAY_MS);
}

export function keptId(
	names: string[],
	lookups: Record<string, Lookup>,
): FoundPaper | null {
	for (const name of names) {
		const kept = lookups[normaliseTitle(name)];
		if (kept && kept.id) {
			return {
				name: name,
				id: normalizeId(kept.id),
				arxivDate: kept.arxivDate || "",
			};
		}
	}
	return null;
}

function isStale(kept: Lookup, today: string) {
	if (kept.id) {
		return false;
	}
	const age = daysBetween(kept.checked, today);
	return Number.isNaN(age) || age > NOT_ON_ARXIV_KEPT_DAYS;
}

function namedPaper(papers: Paper[], name: string) {
	const key = normaliseTitle(name);
	const same = papers.find((paper) => normaliseTitle(paper.title) === key);
	if (same !== undefined) {
		return same;
	}
	return papers.find((paper) => titlesMatch(name, paper.title)) || null;
}

async function lookUp(
	name: string,
	lookups: Record<string, Lookup>,
	today: string,
	run: Run,
) {
	const key = normaliseTitle(name);
	const queries = [`ti:"${titleSearchText(name)}"`];
	const words = wordsQuery(name);
	if (words !== "") {
		queries.push(words);
	}
	let found: Paper | null = null;
	for (const query of queries) {
		// biome-ignore lint/performance/noAwaitInLoops: the second search is asked only when the first found nothing
		const answer = await askArxiv(
			`${ARXIV_API}?search_query=${encodeURIComponent(query)}&max_results=5`,
		);
		if (answer.status === 400) {
			console.error(
				`search.ts: arXiv rejected the title search for "${name}" (${answer.url})`,
			);
			run.failed = true;
			lookups[key] = { id: null, arxivDate: null, checked: today };
			return true;
		}
		if (apiFailed(answer) || !answer.ok) {
			stopArxiv(run, answer);
			return false;
		}
		found = namedPaper(parseFeed(answer.body), name);
		if (found !== null) {
			break;
		}
	}
	let kept: Lookup = { id: null, arxivDate: null, checked: today };
	if (found !== null) {
		kept = {
			id: normalizeId(found.id),
			arxivDate: found.published,
			checked: today,
			title: found.title,
			authors: found.authors,
			abstract: found.abstract || "",
		};
	}
	lookups[key] = kept;
	return true;
}

export async function lookUpTitles(
	read: ReadList[],
	lookups: Record<string, Lookup>,
	today: string,
	run: Run,
): Promise<{ waiting: Set<string> }> {
	const never = [];
	const stale = [];
	const queued = new Set<string>();
	for (const list of read) {
		for (const names of list.matching) {
			if (keptId(names, lookups) !== null) {
				continue;
			}
			for (const name of names) {
				const key = normaliseTitle(name);
				if (queued.has(key)) {
					continue;
				}
				const title = { name: name, names: names, answered: false };
				if (lookups[key] === undefined || lookups[key] === null) {
					never.push(title);
					queued.add(key);
				} else if (isStale(lookups[key], today)) {
					stale.push(title);
					queued.add(key);
				}
			}
		}
	}
	const titles = never.concat(stale);

	let asked = 0;
	let writable = true; // Stop trying after one failure
	for (const title of titles) {
		if (asked >= LOOKUPS_PER_RUN || run.arxivStopped) {
			break;
		}
		if (keptId(title.names, lookups) !== null) {
			continue;
		}
		// biome-ignore lint/performance/noAwaitInLoops: lookups go to arXiv, which asks for spaced-out requests, and stop at the run's lookup budget
		title.answered = await lookUp(title.name, lookups, today, run);
		asked += 1;
		if (title.answered && writable) {
			writable = writeKept("lookups.json", lookups);
		}
	}

	const waiting = new Set<string>();
	for (const title of titles) {
		if (!title.answered && keptId(title.names, lookups) === null) {
			waiting.add(normaliseTitle(title.name));
		}
	}
	return { waiting: waiting };
}

export function notOnArxiv(
	names: string[],
	lookups: Record<string, Lookup>,
): boolean {
	return (
		keptId(names, lookups) === null &&
		names.some((name) => lookups[normaliseTitle(name)] !== undefined)
	);
}

export function listLines(
	list: ReadList,
	lookups: Record<string, Lookup>,
	waiting: Set<string>,
	inDigests: Set<string>,
	run: Run,
): string[] {
	if (list.problem !== null) {
		return [`${list.venue} (${list.url}) (not read: ${list.problem}):`];
	}
	let onArxiv = 0;
	let alreadyIn = 0;
	const candidates = [];
	const notLookedUp: string[] = [];
	for (const names of list.matching) {
		const found = keptId(names, lookups);
		if (found !== null) {
			onArxiv += 1;
			if (inDigests.has(found.id)) {
				alreadyIn += 1;
			} else {
				candidates.push(found);
			}
		} else if (names.some((name) => waiting.has(normaliseTitle(name)))) {
			const firstName = names[0];
			if (firstName !== undefined) {
				notLookedUp.push(firstName);
			}
		}
	}
	// Ties keep list order
	candidates.sort((a, b) => b.arxivDate.localeCompare(a.arxivDate));
	const printed = candidates.slice(0, LIST_LINES);
	const leftOut = candidates.length - printed.length;

	let header = `${list.venue} (${list.url}) (`;
	if (list.published) {
		header += `published ${list.published}`;
	} else {
		header += "publication date unknown";
	}
	if (list.copyKept !== null) {
		header += `; titles from the copy kept ${list.copyKept}`;
	}
	header += `; ${list.titles.length} titles, ${list.matching.length} match the topics, ${onArxiv} on arXiv`;
	if (alreadyIn > 0) {
		header += `, ${alreadyIn} already in the digests`;
	}
	if (leftOut > 0) {
		header += `, ${leftOut} left out`;
	}
	if (notLookedUp.length > 0) {
		header += `, ${notLookedUp.length} not looked up`;
	}
	const lines = [`${header}):`];
	for (const paper of printed) {
		lines.push(
			`${paper.arxivDate} ${paper.id} ${cut(paper.name, TITLE_CHARS)}`,
		);
	}
	if (run.arxivStopped) {
		for (const title of notLookedUp.slice(0, LIST_LINES)) {
			lines.push(`not looked up: ${cut(title, TITLE_CHARS)}`);
		}
	}
	return lines;
}
