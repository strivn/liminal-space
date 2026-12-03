import type { Day } from "./types.ts";

export type OlderDay = {
	day: Day;
	details: HTMLDetailsElement;
	row?: HTMLElement;
	titles?: HTMLElement;
	month: string;
	ids: string[] | null;
	indexEntries: { id: string; type: string }[];
	error: HTMLElement | null;
};

export function olderDayEntries(
	pair: OlderDay,
): { id: string; type: string }[] {
	if (pair.ids !== null) {
		return pair.indexEntries;
	}
	return pair.day.entries;
}

export function olderDayIds(pair: OlderDay): string[] {
	if (pair.ids !== null) {
		return pair.ids;
	}
	return pair.day.entries.map((entry) => entry.id);
}

export function hrefId(link: Element) {
	const href = link.getAttribute("href");
	if (href === null) throw new Error("A contents link has no href");
	return href.slice(1);
}
