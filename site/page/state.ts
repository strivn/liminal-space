import { isDay } from "../../shared/entry-checks.ts";
import { isJsonObject, type JsonObject } from "../../shared/narrow.ts";
import {
	type Depth,
	isDepth,
	type TagName,
	type Takeaway,
} from "../../shared/owner-protocol.ts";
import type {
	AllTakeaways,
	FeedbackMarks,
	OwnerData,
	ReadCounts,
	ReadState,
	Standouts,
	Tags,
} from "./types.ts";

export function newestFirst(takeaways: Takeaway[]): Takeaway[] {
	return takeaways
		.slice()
		.sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
}

export function takeawaysOf(json: Record<string, unknown>): AllTakeaways {
	const all: AllTakeaways = Object.create(null);
	for (const entryId of Object.keys(json)) {
		const list = json[entryId];
		if (!Array.isArray(list)) continue;
		const kept: Takeaway[] = [];
		for (const item of list) {
			if (isTakeaway(item)) kept.push(item);
			else console.warn(`A takeaway on ${entryId} can't be shown:`, item);
		}
		if (kept.length > 0) all[entryId] = newestFirst(kept);
	}
	return all;
}

function isTakeaway(value: unknown): value is Takeaway {
	if (!isJsonObject(value)) return false;
	const question = value.question;
	const edited = value.edited;
	return (
		typeof value.id === "string" &&
		typeof value.text === "string" &&
		typeof value.created === "string" &&
		(question === null || typeof question === "string") &&
		(edited === null || typeof edited === "string") &&
		(value.source === "claude.ai" ||
			value.source === "ChatGPT" ||
			value.source === "page")
	);
}

export function readStateOf(saved: unknown): ReadState {
	if (!isJsonObject(saved)) return Object.create(null);
	const state: ReadState = Object.create(null);
	for (const [id, value] of Object.entries(saved)) {
		if (isJsonObject(value) && isDepth(value.depth))
			state[id] = { depth: value.depth, date: value.date };
	}
	return state;
}

export function copyReadState(state: ReadState): ReadState {
	const copy: ReadState = Object.create(null);
	for (const id of Object.keys(state)) {
		const mark = state[id];
		if (mark !== undefined) copy[id] = { depth: mark.depth, date: mark.date };
	}
	return copy;
}

export function toggleRead(
	state: ReadState,
	id: string,
	depth: Depth,
	today: string,
): void {
	if (state[id] && state[id].depth === depth) {
		delete state[id];
		return;
	}
	state[id] = { depth: depth, date: today };
}

export function readCounts(
	entries: { id: string; type: string }[],
	state: ReadState,
): ReadCounts {
	const counts: ReadCounts = {
		items: entries.length,
		total: 0,
		read: 0,
		abstracts: 0,
		papers: 0,
	};
	for (const entry of entries) {
		if (entry.type !== "paper") continue;
		counts.total += 1;
		const saved = state[entry.id];
		if (saved === undefined) continue;
		if (saved.depth === "abstract") counts.abstracts += 1;
		if (saved.depth === "paper") counts.papers += 1;
	}
	counts.read = counts.abstracts + counts.papers;
	return counts;
}

export function feedbackOf(saved: JsonObject): FeedbackMarks {
	const marks: FeedbackMarks = Object.create(null);
	for (const id of Object.keys(saved)) {
		const value = saved[id];
		if (!isJsonObject(value)) continue;
		if (
			value.mark !== "dislike" &&
			value.mark !== "ok" &&
			value.mark !== "like"
		)
			continue;
		if (typeof value.date !== "string") continue;
		marks[id] = { mark: value.mark, date: value.date };
	}
	return marks;
}

export function standoutsOf(saved: unknown): Standouts {
	const rows: Standouts = Object.create(null);
	if (!isJsonObject(saved)) return rows;
	for (const id of Object.keys(saved)) {
		const value = saved[id];
		if (!isJsonObject(value)) continue;
		if (value.date !== null && !isDay(value.date)) continue;
		if (typeof value.note !== "string") continue;
		rows[id] = { date: value.date, note: value.note };
	}
	return rows;
}

export const TAG_NAMES: TagName[] = ["toRead", "learnFirst"];
export const TAG_LABELS: Record<TagName, string> = {
	toRead: "To read",
	learnFirst: "Learn first",
};

export function tagsOf(saved: unknown): Tags {
	if (!isJsonObject(saved)) return Object.create(null);
	const tags: Tags = Object.create(null);
	for (const id of Object.keys(saved)) {
		const kept = entryTagsOf(saved[id]);
		if (Object.keys(kept).length > 0) tags[id] = kept;
	}
	return tags;
}

export function entryTagsOf(value: unknown): Partial<Record<TagName, true>> {
	const kept: Partial<Record<TagName, true>> = {};
	if (!isJsonObject(value)) return kept;
	for (const name of TAG_NAMES) {
		if (value[name] === true) kept[name] = true;
	}
	return kept;
}

export function toggleTag(tags: Tags, id: string, name: TagName): void {
	setTag(tags, id, name, !matchesTags(tags, id, [name]));
}

export function setTag(
	tags: Tags,
	id: string,
	name: TagName,
	on: boolean,
): void {
	if (!on) {
		clearTag(tags, id, name);
		return;
	}
	if (!tags[id]) tags[id] = {};
	tags[id][name] = true;
}

export function clearTag(tags: Tags, id: string, name: TagName): void {
	if (!tags[id]) return;
	delete tags[id][name];
	if (Object.keys(tags[id]).length === 0) delete tags[id];
}

export function matchesTags(tags: Tags, id: string, names: TagName[]): boolean {
	for (const name of names) {
		if (!tags[id] || tags[id][name] !== true) return false;
	}
	return true;
}

export function takeSiteState<T>(
	fresh: Record<string, T>,
	current: Record<string, T>,
	keeps: (id: string) => boolean,
	copy: (value: T) => T,
): Record<string, T> {
	const next: Record<string, T> = Object.create(null);
	for (const [id, value] of Object.entries(fresh)) {
		if (!keeps(id)) next[id] = copy(value);
	}
	for (const [id, value] of Object.entries(current)) {
		if (keeps(id)) next[id] = copy(value);
	}
	return next;
}

export function copyTags(tags: Tags): Tags {
	const copy: Tags = Object.create(null);
	for (const id of Object.keys(tags)) {
		copy[id] = entryTagsOf(tags[id]);
	}
	return copy;
}

// Stands in until loaded
export function emptyState(): OwnerData {
	return {
		read: Object.create(null),
		tags: Object.create(null),
		comments: Object.create(null),
		feedback: Object.create(null),
		takeaways: Object.create(null),
		standouts: Object.create(null),
	};
}
