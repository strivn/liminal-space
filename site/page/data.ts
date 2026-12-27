import { FIELD_CAPS } from "../../shared/entry-checks.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { OPENALEX_CAPS } from "../../shared/openalex.ts";
import {
	FIRST_DAYS,
	INDEX_PATH,
	type IndexDay,
	type IndexEntry,
	type MonthLine,
	type SearchEntry,
	type SearchFile,
	type SiteIndex,
	STUDY_WORDS_PATH,
} from "../../shared/site-data-shape.ts";
import { hasText, isDay } from "../../shared/text.ts";

export function isOwnerPage() {
	if (typeof location === "undefined") return false;
	return (
		location.pathname.endsWith("/owner/") ||
		location.pathname.endsWith("/owner/index.html")
	);
}

export function siteFile(path: string) {
	if (isOwnerPage()) return `../${path}`;
	return path;
}

export type MonthLoader = (month: string) => Promise<unknown[]>;

type JsonAnswer = { status: number; json: unknown };

// Relative paths work under /liminal-space/
export async function fetchJson(path: string): Promise<JsonAnswer> {
	let response: Response;
	try {
		response = await fetch(path);
	} catch {
		return { status: 0, json: null };
	}
	let json: unknown = null;
	try {
		json = await response.json();
	} catch {
		json = null;
	}
	return { status: response.status, json: json };
}

export function readIndex(json: unknown): SiteIndex | null {
	if (
		!isJsonObject(json) ||
		!Array.isArray(json.days) ||
		!isJsonObject(json.months)
	) {
		return null;
	}
	// No prototype keeps __proto__ safe
	const months: Record<string, string> = Object.create(null);
	for (const month of Object.keys(json.months)) {
		const name = json.months[month];
		if (typeof name === "string") {
			months[month] = name;
		}
	}
	const days: IndexDay[] = [];
	const listedDays: unknown[] = json.days;
	for (const day of listedDays) {
		if (!isJsonObject(day) || typeof day.date !== "string") continue;
		if (typeof day.month !== "string" || !Array.isArray(day.entries)) continue;
		if (months[day.month] === undefined) continue;
		const entries: IndexEntry[] = [];
		const listed: unknown[] = day.entries;
		for (const entry of listed) {
			if (!isJsonObject(entry) || typeof entry.id !== "string") continue;
			if (typeof entry.type !== "string") continue;
			const listed: IndexEntry = { id: entry.id, type: entry.type };
			if (typeof entry.study === "string" && STUDY_WORDS_PATH.test(entry.study))
				listed.study = entry.study;
			entries.push(listed);
		}
		days.push({ date: day.date, month: day.month, entries: entries });
	}
	return { days: days, months: months };
}

// Null unless index matches
export function readNewestFile(
	json: unknown,
	days: IndexDay[],
): MonthLine[] | null {
	if (!isJsonObject(json) || !Array.isArray(json.lines)) return null;
	const first = days.slice(0, FIRST_DAYS);
	const dates = new Set(first.map((day) => day.date));
	const ids = new Set<unknown>();
	const lines: MonthLine[] = [];
	const listed: unknown[] = json.lines;
	for (const line of listed) {
		if (!isJsonObject(line) || typeof line.date !== "string") return null;
		if (!dates.has(line.date) || !Array.isArray(line.entries)) return null;
		const entries: unknown[] = line.entries;
		for (const entry of entries) {
			if (isJsonObject(entry)) ids.add(entry.id);
		}
		lines.push({ date: line.date, entries: entries });
	}
	const complete = first.every((day) =>
		day.entries.every((entry) => ids.has(entry.id)),
	);
	return complete ? lines : null;
}

export function createMonthLoader(index: SiteIndex): MonthLoader {
	let months = index.months;
	const loads = new Map<string, Promise<unknown[]>>();

	async function fetchMonth(month: string): Promise<unknown[]> {
		const name = months[month];
		if (name === undefined)
			throw new Error(`The index names no file for ${month}`);
		let answer = await fetchJson(siteFile(`data/${name}`));
		if (answer.status === 404) {
			const fresh = await fetchJson(siteFile(INDEX_PATH));
			const freshIndex = readIndex(fresh.json);
			if (fresh.status === 200 && freshIndex !== null) {
				months = freshIndex.months;
			}
			const newName = months[month];
			if (newName !== undefined && newName !== name) {
				answer = await fetchJson(siteFile(`data/${newName}`));
			}
		}
		const json = answer.json;
		if (
			answer.status !== 200 ||
			!isJsonObject(json) ||
			!Array.isArray(json.lines)
		) {
			throw new Error(`The file for ${month} couldn't be loaded`);
		}
		const lines: unknown[] = json.lines;
		return lines;
	}

	return (month: string) => {
		let pending = loads.get(month);
		if (pending === undefined) {
			pending = fetchMonth(month);
			loads.set(month, pending);
			// Forget failed loads
			pending.catch(() => loads.delete(month));
		}
		return pending;
	};
}

export function readSearchFile(json: unknown): SearchFile | null {
	if (!isJsonObject(json) || !Array.isArray(json.entries)) return null;
	const entries: SearchEntry[] = [];
	const listed: unknown[] = json.entries;
	for (const entry of listed) {
		const kept = readSearchEntry(entry);
		if (kept !== null) entries.push(kept);
	}
	return { entries: entries };
}

export function searchEntriesOf(index: SiteIndex): SearchEntry[] {
	return index.days.flatMap((day) =>
		day.entries.map((entry) => ({
			id: entry.id,
			date: day.date,
			type: entry.type,
			topic: null,
			keywords: [],
			venue: null,
		})),
	);
}

function readSearchEntry(entry: unknown): SearchEntry | null {
	if (
		!isJsonObject(entry) ||
		!isCapped(entry.id, FIELD_CAPS.id) ||
		!isDay(entry.date) ||
		typeof entry.type !== "string" ||
		!Array.isArray(entry.keywords) ||
		entry.keywords.length > OPENALEX_CAPS.keywords
	) {
		return null;
	}
	const keywords: unknown[] = entry.keywords;
	if (!keywords.every((keyword) => isCapped(keyword, OPENALEX_CAPS.text))) {
		return null;
	}
	let topic: SearchEntry["topic"] = null;
	if (entry.topic !== null) {
		if (
			!isJsonObject(entry.topic) ||
			!isCapped(entry.topic.name, OPENALEX_CAPS.text) ||
			!isCapped(entry.topic.field, OPENALEX_CAPS.text)
		) {
			return null;
		}
		topic = { name: entry.topic.name, field: entry.topic.field };
	}
	if (entry.venue !== null && !isCapped(entry.venue, FIELD_CAPS.source)) {
		return null;
	}
	return {
		id: entry.id,
		date: entry.date,
		type: entry.type,
		topic: topic,
		keywords: keywords.filter((keyword) => typeof keyword === "string"),
		venue: entry.venue,
	};
}

export function isCapped(value: unknown, cap: number): value is string {
	return hasText(value) && value.length <= cap;
}
