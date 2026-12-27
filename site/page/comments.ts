// Comment data helpers

import { isJsonObject } from "../../shared/narrow.ts";
import type { ThreadPlace } from "../../shared/owner-protocol.ts";
import { SHORT_MONTHS } from "./days.ts";
import type { AllComments, SavedComment, Thread } from "./types.ts";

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
	const partsOf = (date: Date): Record<string, string> =>
		Object.fromEntries(
			format.formatToParts(date).map((part) => [part.type, part.value]),
		);
	const parts = partsOf(new Date(iso));
	let day = `${Number(parts.day)} ${SHORT_MONTHS[Number(parts.month) - 1]}`;
	if (parts.year !== partsOf(now).year) day += ` ${parts.year}`;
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
	threads: Thread[],
	threadId: string,
	commentId: string,
): Thread[] {
	return threads.flatMap((thread) => {
		if (thread.id !== threadId) return [thread];
		// First comment takes the thread
		if (thread.comments[0]?.id === commentId)
			return thread.highlight === true ? [{ ...thread, comments: [] }] : [];
		const kept = thread.comments.filter((comment) => comment.id !== commentId);
		return [{ ...thread, comments: kept }];
	});
}

function isComment(value: unknown): value is SavedComment {
	return (
		isJsonObject(value) &&
		typeof value.id === "string" &&
		typeof value.text === "string" &&
		!Number.isNaN(Date.parse(String(value.created)))
	);
}

function isThread(value: unknown): value is Thread {
	if (!isJsonObject(value) || typeof value.id !== "string") return false;
	if (!Array.isArray(value.comments) || !value.comments.every(isComment))
		return false;
	const empty = value.comments.length === 0;
	if (value.field === null || value.field === undefined) return !empty;
	return (
		(value.field === "title" || value.field === "abstract") &&
		typeof value.passage === "string" &&
		value.passage !== "" &&
		Number.isInteger(value.occurrence) &&
		Number(value.occurrence) >= 1 &&
		(!empty || value.highlight === true)
	);
}

export function usableThreads(value: unknown): Thread[] {
	return Array.isArray(value) ? value.filter(isThread) : [];
}

export function commentsOf(saved: Record<string, unknown>): AllComments {
	// Prototype-free, so __proto__ is safe
	const all: AllComments = Object.create(null);
	for (const [entryId, stored] of Object.entries(saved)) {
		const threads = usableThreads(stored);
		if (!Array.isArray(stored) || threads.length < stored.length)
			console.warn(
				`Comments on ${entryId} that can't be shown were skipped:`,
				stored,
			);
		all[entryId] = threads;
	}
	return all;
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
): Thread | null {
	return all[entryId]?.find((thread) => thread.id === threadId) ?? null;
}

export function threadPlace(thread: Thread): ThreadPlace {
	if (!thread.field)
		return { id: thread.id, field: null, passage: null, occurrence: null };
	const { id, field, passage, occurrence } = thread;
	return { id, field, passage, occurrence };
}

export function threadList(all: AllComments, entryId: string): Thread[] {
	return all[entryId] ?? [];
}

// Local changes the site lacks
type Unstored = {
	sending: (commentId: string) => boolean;
	deleting: (commentId: string) => boolean;
	addingThread: (threadId: string) => boolean;
	droppingThread: (threadId: string) => boolean;
};

export function mergeThreads(
	site: Thread[],
	local: Thread[],
	unstored: Unstored,
): Thread[] {
	const merged = site
		.filter((thread) => !unstored.droppingThread(thread.id))
		.map((thread) => ({
			...thread,
			comments: thread.comments.filter(
				(comment) => !unstored.deleting(comment.id),
			),
		}));
	for (const thread of local) {
		const mine = thread.comments.filter((comment) =>
			unstored.sending(comment.id),
		);
		const stored = merged.find((each) => each.id === thread.id);
		if (stored === undefined) {
			if (mine.length > 0 || unstored.addingThread(thread.id))
				merged.push({ ...thread, comments: mine });
			continue;
		}
		for (const comment of mine) {
			const at = stored.comments.findIndex((each) => each.id === comment.id);
			if (at === -1) stored.comments.push(comment);
			else stored.comments[at] = comment;
		}
	}
	// Deletes can empty a thread
	return merged.filter(
		(thread) => thread.comments.length > 0 || thread.highlight === true,
	);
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
