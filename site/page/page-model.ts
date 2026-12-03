import { type OlderDay, olderDayEntries } from "./older-day.ts";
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

export function heatmapData(model: PageModel) {
	const heatDays: {
		date: string;
		entries: { id: string; type: string }[];
	}[] = [{ date: model.newest.date, entries: model.newest.entries }];
	for (const pair of model.olderPairs) {
		heatDays.push({ date: pair.day.date, entries: olderDayEntries(pair) });
	}
	return heatDays;
}
