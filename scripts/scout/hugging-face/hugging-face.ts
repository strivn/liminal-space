// Hugging Face's daily papers

import { isJsonObject } from "../../../shared/narrow.ts";
import { request } from "../../lib/http.ts";

const HF_API = process.env.HF_API || "https://huggingface.co/api";
const HF_RECHECKED = 10;

export type HuggingFacePaper = {
	id: string;
	title: string;
	abstract: string;
	authors: string[];
	published: string;
	listed: string;
	upvotes: number;
	fromList: boolean;
};

type JsonAnswer = { json: unknown } | { problem: string; status?: number };

function oneLine(value: unknown) {
	return String(value || "")
		.replace(/\s+/g, " ")
		.trim();
}

function listItemPaper(item: unknown, date: string): HuggingFacePaper | null {
	if (
		!isJsonObject(item) ||
		!isJsonObject(item.paper) ||
		typeof item.paper.id !== "string"
	) {
		return null;
	}
	const paper = item.paper;
	const authors: string[] = [];
	if (Array.isArray(paper.authors)) {
		for (const author of paper.authors) {
			if (isJsonObject(author) && typeof author.name === "string") {
				authors.push(author.name);
			}
		}
	}
	return {
		id: String(paper.id),
		title: oneLine(paper.title),
		abstract: oneLine(paper.summary),
		authors: authors,
		published: String(paper.publishedAt || "").slice(0, 10),
		listed: date,
		upvotes: Number(paper.upvotes) || 0,
		fromList: true,
	};
}

function listedPapers(listItemsByDate: Record<string, unknown[]>) {
	const days = Object.keys(listItemsByDate).sort();
	const papers: HuggingFacePaper[] = [];
	const byId = new Map<string, HuggingFacePaper>();
	for (const date of days) {
		for (const item of listItemsByDate[date] || []) {
			const paper = listItemPaper(item, date);
			if (paper === null) {
				continue;
			}
			const seen = byId.get(paper.id);
			if (seen === undefined) {
				papers.push(paper);
				byId.set(paper.id, paper);
			} else if (paper.upvotes > seen.upvotes) {
				seen.upvotes = paper.upvotes;
			}
		}
	}
	return papers;
}

export function rankHuggingFace(
	listItemsByDate: Record<string, unknown[]>,
	liveCounts: Record<string, number>,
): HuggingFacePaper[] {
	const listed = listedPapers(listItemsByDate);
	// Stable sort keeps list order
	const mostUpvoted = listed
		.slice()
		.sort((a, b) => b.upvotes - a.upvotes)
		.slice(0, HF_RECHECKED);
	const ranked: HuggingFacePaper[] = [];
	for (const paper of listed) {
		if (!mostUpvoted.includes(paper)) {
			continue;
		}
		// Object.hasOwn skips inherited names
		const liveCount = liveCounts[paper.id];
		if (Object.hasOwn(liveCounts, paper.id) && liveCount !== undefined) {
			ranked.push(
				Object.assign({}, paper, { upvotes: liveCount, fromList: false }),
			);
		} else {
			ranked.push(paper);
		}
	}
	return ranked.sort((a, b) => b.upvotes - a.upvotes);
}

export function latestList(
	listItemsByDate: Record<string, unknown[]>,
): HuggingFacePaper[] {
	const days = Object.keys(listItemsByDate).sort().reverse();
	for (const date of days) {
		const papers = listedPapers({ [date]: listItemsByDate[date] || [] });
		if (papers.length > 0) {
			return papers;
		}
	}
	return [];
}

async function getJson(url: string): Promise<JsonAnswer> {
	const answer = await request(url);
	if ("problem" in answer) {
		return { problem: answer.problem };
	}
	if (!answer.ok) {
		return {
			problem: `answered HTTP ${answer.status}`,
			status: answer.status,
		};
	}
	try {
		return { json: JSON.parse(answer.text()) };
	} catch {
		return { problem: "answered with something that isn't JSON" };
	}
}

export async function huggingFacePapers(
	days: string[],
	endsToday: boolean,
): Promise<{ papers: HuggingFacePaper[] } | { problem: string }> {
	const newestDay = days[days.length - 1];
	const lists: Record<string, unknown[]> = {};
	for (const date of days) {
		const url = `${HF_API}/daily_papers?date=${date}&limit=100`;
		// biome-ignore lint/performance/noAwaitInLoops: stops at the first failed day: the ranking needs every day's list
		const answer = await getJson(url);
		if (
			"problem" in answer &&
			answer.status === 400 &&
			endsToday &&
			date === newestDay
		) {
			lists[date] = [];
			continue;
		}
		if ("problem" in answer) {
			return { problem: `${answer.problem} (${url})` };
		}
		if (!Array.isArray(answer.json)) {
			return { problem: `answered JSON that isn't a list (${url})` };
		}
		lists[date] = answer.json;
	}

	const liveCounts: Record<string, number> = {};
	for (const paper of rankHuggingFace(lists, {})) {
		// biome-ignore lint/performance/noAwaitInLoops: one record at a time, so only one request to Hugging Face is open
		const answer = await getJson(`${HF_API}/papers/${paper.id}`);
		if (
			"json" in answer &&
			isJsonObject(answer.json) &&
			typeof answer.json.upvotes === "number"
		) {
			liveCounts[paper.id] = answer.json.upvotes;
		}
	}
	const papers = rankHuggingFace(lists, liveCounts);
	for (const paper of latestList(lists)) {
		if (!papers.some((ranked) => ranked.id === paper.id)) {
			papers.push(paper);
		}
	}
	return { papers: papers };
}
