// Comment data helpers

import { isJsonObject } from "../../shared/narrow.ts";
import type { ThreadPlace } from "../../shared/owner-protocol.ts";
import { SHORT_MONTHS } from "./days.ts";
import type { AllComments, StoredThread, Thread } from "./types.ts";

export function commentTime(iso: string, now: Date, timeZone?: string): string {
	const format = new Intl.DateTimeFormat("en-GB", {
		timeZone: timeZone,
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	// Labelled date pieces
	const parts: Record<string, string> = {};
	for (const part of format.formatToParts(new Date(iso)))
		parts[part.type] = part.value;
	let nowYear = "";
	for (const part of format.formatToParts(now)) {
		if (part.type === "year") nowYear = part.value;
	}
	let day = `${Number(parts.day)} ${SHORT_MONTHS[Number(parts.month) - 1]}`;
	if (parts.year !== nowYear) day += ` ${parts.year}`;
	return `${day}, ${parts.hour}:${parts.minute}`;
}

// Matches may overlap
export function findPassage(
	text: string,
	passage: string,
	occurrence: number,
): number {
	let index = -1;
	for (let found = 0; found < occurrence; found++) {
		index = text.indexOf(passage, index + 1);
		if (index === -1) return -1;
	}
	return index;
}

export function occurrenceOf(
	text: string,
	passage: string,
	start: number,
): number {
	let count = 0;
	let index = text.indexOf(passage);
	while (index !== -1 && index <= start) {
		count += 1;
		if (index === start) return count;
		index = text.indexOf(passage, index + 1);
	}
	return 0;
}

export function deleteQuestion(thread: Thread, index: number): string {
	if (index > 0) return "Delete this reply?";
	const replies = thread.comments.length - 1;
	if (replies === 0) return "Delete this comment?";
	if (replies === 1) return "Delete this comment and its 1 reply?";
	return `Delete this comment and its ${replies} replies?`;
}

export function removeComment(
	threads: unknown[],
	threadId: string,
	commentId: string,
): unknown[] {
	const kept: unknown[] = [];
	for (const thread of threads) {
		if (!isJsonObject(thread) || thread.id !== threadId) {
			kept.push(thread);
			continue;
		}
		if (!Array.isArray(thread.comments))
			throw new TypeError(`Thread ${threadId} has no list of comments`);
		const threadComments: unknown[] = thread.comments;
		const first = threadComments[0];
		const takesThread =
			threadComments.length > 0 &&
			isJsonObject(first) &&
			first.id === commentId;
		if (takesThread && thread.highlight !== true) continue;
		const copy: Record<string, unknown> = {};
		for (const key of Object.keys(thread)) {
			copy[key] = thread[key];
		}
		copy.comments = threadComments.filter(
			(comment) => !isJsonObject(comment) || comment.id !== commentId,
		);
		if (takesThread) copy.comments = [];
		kept.push(copy);
	}
	return kept;
}

export function usableThreads(value: unknown): Thread[] {
	if (!Array.isArray(value)) return [];
	const threads: unknown[] = value;
	const usable: Thread[] = [];
	for (const thread of threads) {
		if (!isJsonObject(thread) || typeof thread.id !== "string") continue;
		if (!Array.isArray(thread.comments)) continue;
		const empty = thread.comments.length === 0;
		if (empty && thread.highlight !== true) continue;
		const comments: unknown[] = thread.comments;
		let commentsOk = true;
		for (const comment of comments) {
			if (
				!isJsonObject(comment) ||
				typeof comment.id !== "string" ||
				typeof comment.text !== "string"
			)
				commentsOk = false;
			else if (Number.isNaN(Date.parse(String(comment.created))))
				commentsOk = false;
		}
		if (!commentsOk) continue;
		const anchored = thread.field === "title" || thread.field === "abstract";
		const whole = thread.field === null || thread.field === undefined;
		if (!anchored && !whole) continue;
		if (empty && !anchored) continue;
		if (
			anchored &&
			(typeof thread.passage !== "string" || thread.passage === "")
		)
			continue;
		const occurrence = thread.occurrence;
		if (
			anchored &&
			!(
				typeof occurrence === "number" &&
				Number.isInteger(occurrence) &&
				occurrence >= 1
			)
		)
			continue;
		// Narrowed by the checks above
		usable.push(thread as Thread);
	}
	return usable;
}

export function replyCountText(hidden: number): string {
	return `${hidden} more replies`;
}

export function showsFolded(
	thread: Thread,
	open: ReadonlySet<string>,
): boolean {
	return thread.comments.length >= 4 && !open.has(thread.id);
}

export function stackTops(
	wanted: number[],
	heights: number[],
	gap: number,
	floor: number,
): number[] {
	const tops: number[] = [];
	for (let i = 0; i < wanted.length; i++) {
		// Missing index becomes NaN
		let top = Math.max(Number(wanted[i]), floor);
		if (i > 0)
			top = Math.max(top, Number(tops[i - 1]) + Number(heights[i - 1]) + gap);
		tops.push(top);
	}
	return tops;
}

export function findThread(
	all: AllComments,
	entryId: string,
	threadId: string,
): StoredThread | null {
	for (const thread of threadList(all, entryId)) {
		// Narrowed by the isArray check
		if (
			isJsonObject(thread) &&
			thread.id === threadId &&
			Array.isArray(thread.comments)
		)
			return thread as StoredThread;
	}
	return null;
}

export function threadPlace(thread: Record<string, unknown>): ThreadPlace {
	const place: ThreadPlace = {
		id: String(thread.id),
		field: null,
		passage: null,
		occurrence: null,
	};
	if (thread.field === "title" || thread.field === "abstract") {
		place.field = thread.field;
	}
	if (typeof thread.passage === "string") {
		place.passage = thread.passage;
	}
	if (typeof thread.occurrence === "number") {
		place.occurrence = thread.occurrence;
	}
	return place;
}

export function threadList(all: AllComments, entryId: string): unknown[] {
	if (Array.isArray(all[entryId])) return all[entryId];
	return [];
}

// Local changes the site lacks
type Unstored = {
	sending: (commentId: string) => boolean;
	deleting: (commentId: string) => boolean;
	addingThread: (threadId: string) => boolean;
	droppingThread: (threadId: string) => boolean;
};

export function mergeThreads(
	site: unknown[],
	local: unknown[],
	unstored: Unstored,
): unknown[] {
	const idOf = (value: unknown) =>
		isJsonObject(value) ? String(value.id) : "";
	const merged = site.flatMap((thread) => {
		if (!isJsonObject(thread) || !Array.isArray(thread.comments))
			return [thread];
		if (unstored.droppingThread(idOf(thread))) return [];
		const comments = thread.comments.filter(
			(comment) => !unstored.deleting(idOf(comment)),
		);
		return [{ ...thread, comments: comments }];
	});
	for (const thread of local) {
		if (!isJsonObject(thread) || !Array.isArray(thread.comments)) continue;
		const mine = thread.comments.filter((comment) =>
			unstored.sending(idOf(comment)),
		);
		const stored = merged.find((each) => idOf(each) === idOf(thread));
		if (!isJsonObject(stored) || !Array.isArray(stored.comments)) {
			if (mine.length > 0 || unstored.addingThread(idOf(thread)))
				merged.push({ ...thread, comments: mine });
			continue;
		}
		for (const comment of mine) {
			const at = stored.comments.findIndex(
				(each) => idOf(each) === idOf(comment),
			);
			if (at === -1) stored.comments.push(comment);
			else stored.comments[at] = comment;
		}
	}
	return merged;
}

// Slides down near page end
export function readingLine(
	windowHeight: number,
	scrollRange: number,
	scrollY: number,
	lastTitleTop: number,
): number {
	const line = 0.35 * windowHeight;
	const leftToScroll = scrollRange - scrollY;
	// Last title's shortfall at bottom
	const shortfall = lastTitleTop - leftToScroll - line;
	if (shortfall <= 0 || scrollRange <= 0) return line;
	// Short pages use all scroll
	const stretch = Math.min(shortfall, scrollRange);
	if (leftToScroll >= stretch) return line;
	return line + shortfall * (1 - leftToScroll / stretch);
}
