import { readCounts } from "./state.ts";
import type { Day, Entry, HeatLevel, ReadCounts, ReadState } from "./types.ts";

const JAKARTA_DATE = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Asia/Jakarta",
});
const DAY_LABEL = new Intl.DateTimeFormat("en-GB", {
	weekday: "long",
	day: "numeric",
	month: "long",
	timeZone: "UTC",
});
export const LONG_DATE = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});
export const DAY_MONTH = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	timeZone: "UTC",
});
const DAY_MS = 86400000;

// Dates are read as UTC
export function utcDay(date: string): Date {
	return new Date(`${date}T00:00:00Z`);
}

export function addDays(date: string, count: number): string {
	const day = utcDay(date);
	day.setUTCDate(day.getUTCDate() + count);
	return day.toISOString().slice(0, 10);
}

// Monday is 0
export function weekday(date: string): number {
	return (utcDay(date).getUTCDay() + 6) % 7;
}

// Merge same-date lines
export function mergeDays(lines: Day[]): Day[] {
	const byDate = new Map<string, Entry[]>();
	for (const line of lines) {
		let dayEntries = byDate.get(line.date);
		if (dayEntries === undefined) {
			dayEntries = [];
			byDate.set(line.date, dayEntries);
		}
		dayEntries.push(...(line.entries || []));
	}
	return [...byDate]
		.map(([date, entries]) => ({ date, entries }))
		.sort((a, b) => b.date.localeCompare(a.date));
}

export function jakartaToday(now: Date): string {
	return JAKARTA_DATE.format(now);
}

export function dayLabel(date: string): string {
	return DAY_LABEL.format(utcDay(date));
}

// Intl says Sept, not Sep
const SHORT_WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const SHORT_MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];
export function shortDayLabel(date: string): string {
	const day = utcDay(date);
	return `${SHORT_WEEKDAYS[weekday(date)]} ${day.getUTCDate()} ${SHORT_MONTHS[day.getUTCMonth()]}`;
}

export function itemCount(n: number) {
	return n + (n === 1 ? " item" : " items");
}

export function entryWord(n: number) {
	return n === 1 ? "entry" : "entries";
}

type HeaderDay = { day: string; warning: string | null };
export function headerDay(days: Day[], today: string): HeaderDay | null {
	const newest = days[0];
	if (newest === undefined) return null;
	const age = Math.round(
		(utcDay(today).getTime() - utcDay(newest.date).getTime()) / DAY_MS,
	);
	let warning: string | null = null;
	if (age >= 2) warning = `No new digest for ${age} days`;
	return { day: dayLabel(newest.date), warning: warning };
}

function papersReadText(read: number, total: number): string {
	return `${read} of ${plural(total, "paper")} read`;
}

type PaperProgress = { read: number; total: number; text: string };
export function paperProgress(
	entries: Entry[],
	state: ReadState,
): PaperProgress {
	const counts = readCounts(entries, state);
	return {
		read: counts.read,
		total: counts.total,
		text: papersReadText(counts.read, counts.total),
	};
}

export function dayCrowned(
	entries: { id: string; type: string }[],
	state: ReadState,
): boolean {
	return readCounts(entries, state).papers > 0;
}

export function weekCrowned(
	monday: string,
	entriesByDate: Map<string, { id: string; type: string }[]>,
	state: ReadState,
): boolean {
	for (let offset = 0; offset < 7; offset++) {
		const entries = entriesByDate.get(addDays(monday, offset)) || [];
		if (readCounts(entries, state).read === 0) return false;
	}
	return true;
}

// Whole numbers: half is some
export function heatLevel(read: number, total: number): HeatLevel {
	if (total === 0) return "no-digest";
	if (read === 0) return "none";
	if (read * 2 <= total) return "some";
	if (read < total) return "most";
	return "all";
}

const HEATMAP_DAYS = 84;
export function heatmapDays(today: string): string[] {
	const first = addDays(today, 1 - HEATMAP_DAYS);
	return Array.from({ length: HEATMAP_DAYS }, (_, index) =>
		addDays(first, index),
	);
}

function plural(n: number, word: string) {
	if (n === 1) return `${n} ${word}`;
	return `${n} ${word}s`;
}

export function heatCaption(date: string, counts: ReadCounts): string {
	const label = shortDayLabel(date);
	if (counts.items === 0) return `${label} · no digest`;
	if (counts.total === 0) return `${label} · no papers`;
	return `${label} · ${papersReadText(counts.read, counts.total)}`;
}

export function heatTitle(date: string, counts: ReadCounts): string {
	const title = heatCaption(date, counts);
	if (counts.total === 0) return title;
	const parts: string[] = [];
	if (counts.abstracts) parts.push(plural(counts.abstracts, "abstract"));
	if (counts.papers) parts.push(plural(counts.papers, "paper"));
	if (!parts.length) return title;
	return `${title} · ${parts.join(", ")}`;
}
