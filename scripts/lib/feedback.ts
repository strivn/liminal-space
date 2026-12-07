import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonObject } from "../../shared/narrow.ts";
import type { Feedback } from "../../shared/owner-protocol.ts";
import { cacheFolder } from "./cli.ts";

export const FEEDBACK_DAYS = 30;
export const FEEDBACK_LIMIT = 10;

export type FeedbackPaper = {
	id: string;
	title: string;
	abstract: string;
	date: string;
};
export type Interest = "acceptable" | "strong interest";
const INTEREST_OF: Record<Exclude<Feedback, "dislike">, Interest> = {
	ok: "acceptable",
	like: "strong interest",
};
export type LikedPaper = FeedbackPaper & { interest: Interest };
export type FeedbackFile = {
	liked: LikedPaper[];
	disliked: FeedbackPaper[];
};
export type FeedbackRow = { mark: Feedback; date: string; entry: unknown };

export function feedbackPath(): string {
	return join(cacheFolder(), "feedback.json");
}

export function feedbackFileOf(rows: FeedbackRow[]): FeedbackFile {
	const file: FeedbackFile = { liked: [], disliked: [] };
	const okPapers: LikedPaper[] = [];
	// ISO dates sort as text
	const newestFirst = rows.toSorted((a, b) => b.date.localeCompare(a.date));
	for (const row of newestFirst) {
		const entry = row.entry;
		if (!isJsonObject(entry) || entry.type !== "paper") continue;
		if (typeof entry.id !== "string" || typeof entry.title !== "string")
			continue;
		if (typeof entry.abstract !== "string") continue;
		const paper: FeedbackPaper = {
			id: entry.id,
			title: entry.title,
			abstract: entry.abstract,
			date: row.date,
		};
		if (row.mark === "dislike") {
			if (file.disliked.length < FEEDBACK_LIMIT) file.disliked.push(paper);
		} else if (row.mark === "like") {
			file.liked.push({ ...paper, interest: INTEREST_OF.like });
		} else {
			okPapers.push({ ...paper, interest: INTEREST_OF.ok });
		}
	}
	// Likes first, then OK papers
	file.liked = [...file.liked, ...okPapers].slice(0, FEEDBACK_LIMIT);
	return file;
}

export function readFeedback(): FeedbackFile {
	const empty: FeedbackFile = { liked: [], disliked: [] };
	let text: string;
	try {
		text = readFileSync(feedbackPath(), "utf8");
	} catch {
		return empty;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return empty;
	}
	if (
		!isJsonObject(parsed) ||
		!Array.isArray(parsed.liked) ||
		!Array.isArray(parsed.disliked)
	) {
		return empty;
	}
	return { liked: parsed.liked, disliked: parsed.disliked };
}
