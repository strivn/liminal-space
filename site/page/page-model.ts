import { type OlderDay, olderDayEntries } from "./older-day.ts";
import { type FeedView, feedViewOf } from "./selected.ts";
import type { Day, Skipped } from "./types.ts";

export type PageModel = {
	newest: Day;
	newestSection: HTMLElement;
	newestDate: string;
	today: string;
	olderPairs: OlderDay[];
	header: HTMLElement;
	skipped: Skipped[];
	warning: HTMLElement | null;
};

export function heatmapData(model: PageModel, view: FeedView) {
	const inView = (entries: { id: string; type: string }[]) =>
		entries.filter((entry) => feedViewOf(entry.type) === view);
	const heatDays: {
		date: string;
		entries: { id: string; type: string }[];
	}[] = [{ date: model.newest.date, entries: inView(model.newest.entries) }];
	for (const pair of model.olderPairs) {
		heatDays.push({
			date: pair.day.date,
			entries: inView(olderDayEntries(pair)),
		});
	}
	return heatDays;
}
