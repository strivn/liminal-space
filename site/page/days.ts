import type { FeedView } from "./selected.ts";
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

// Dates are read as UTC
export function dayLabel(date: string): string {
	return DAY_LABEL.format(new Date(`${date}T00:00:00Z`));
}

// Intl says Sept, not Sep
const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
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
	const day = new Date(`${date}T00:00:00Z`);
	return (
		SHORT_WEEKDAYS[day.getUTCDay()] +
		" " +
		day.getUTCDate() +
		" " +
		SHORT_MONTHS[day.getUTCMonth()]
	);
}

export function itemCount(n: number) {
	return n + (n === 1 ? " item" : " items");
}

export type HeaderDay = { day: string; warning: string | null };
export function headerDay(days: Day[], today: string): HeaderDay | null {
	const newest = days[0];
	if (newest === undefined) return null;
	const age = Math.round(
		(Date.parse(`${today}T00:00:00Z`) -
			Date.parse(`${newest.date}T00:00:00Z`)) /
			DAY_MS,
	);
	let warning: string | null = null;
	if (age >= 2) warning = `No new digest for ${age} days`;
	return { day: dayLabel(newest.date), warning: warning };
}

function papersReadText(read: number, total: number): string {
	return `${read} of ${plural(total, "paper")} read`;
}

export type PaperProgress = { read: number; total: number; text: string };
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
	const start = Date.parse(`${monday}T00:00:00Z`);
	for (let offset = 0; offset < 7; offset++) {
		const date = new Date(start + offset * DAY_MS).toISOString().slice(0, 10);
		const entries = entriesByDate.get(date) || [];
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

// Counted in UTC
const HEATMAP_DAYS = 84;
export function heatmapDays(today: string): string[] {
	const end = Date.parse(`${today}T00:00:00Z`);
	const days: string[] = [];
	for (let back = HEATMAP_DAYS - 1; back >= 0; back--)
		days.push(new Date(end - back * DAY_MS).toISOString().slice(0, 10));
	return days;
}

export function plural(n: number, word: string) {
	if (n === 1) return `${n} ${word}`;
	return `${n} ${word}s`;
}

export function heatCaption(
	date: string,
	counts: ReadCounts,
	view: FeedView = "papers",
): string {
	const label = shortDayLabel(date);
	if (counts.items === 0) return `${label} · no digest`;
	if (view === "news") return `${label} · ${itemCount(counts.items)}`;
	if (counts.total === 0) return `${label} · no papers`;
	return `${label} · ${papersReadText(counts.read, counts.total)}`;
}

export function heatTitle(
	date: string,
	counts: ReadCounts,
	view: FeedView = "papers",
): string {
	const title = heatCaption(date, counts, view);
	if (counts.total === 0) return title;
	const parts: string[] = [];
	if (counts.abstracts) parts.push(plural(counts.abstracts, "abstract"));
	if (counts.papers) parts.push(plural(counts.papers, "paper"));
	if (!parts.length) return title;
	return `${title} · ${parts.join(", ")}`;
}
