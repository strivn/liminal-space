// Hides non-matching entries
import { el } from "./dom.ts";
import { hrefId, type OlderDay, olderDayIds } from "./older-day.ts";
import type { Day } from "./types.ts";

export type FilterLayout = {
	main: HTMLElement;
	newest: Day;
	newestSection: HTMLElement;
	older: OlderDay[];
	contents: HTMLElement;
	onFilter: () => void;
};

export function createFeedFilter(layout: FilterLayout, reset: () => void) {
	let hidden: HTMLElement[] = [];
	let openBefore: boolean[] | null = null;
	let emptyNote: HTMLElement | null = null;
	let shownNow: ReadonlySet<string> = new Set();
	let narrowedNow = false;
	const newestMonth = layout.newest.date.slice(0, 7);

	function restoreOpen() {
		const saved = openBefore;
		if (saved === null) return;
		layout.older.forEach((pair, i) => {
			pair.details.open = Boolean(saved[i]);
		});
		openBefore = null;
	}

	// Hide an element, remembered.
	function hide(element: Element | null | undefined) {
		if (!(element instanceof HTMLElement))
			throw new Error("The Feed filter can't hide a missing element");
		element.hidden = true;
		hidden.push(element);
	}

	// Entries and contents titles
	function hideUnshown(entries: ParentNode, titles: ParentNode) {
		for (const article of entries.querySelectorAll("article.entry")) {
			if (!shownNow.has(article.id)) hide(article);
		}
		for (const link of titles.querySelectorAll("li > a")) {
			if (!shownNow.has(hrefId(link))) hide(link.parentElement);
		}
		// Empty groups go.
		for (const list of titles.querySelectorAll("ul")) {
			const titleShown = [...list.children].some(
				(item) => !(item instanceof HTMLElement) || !item.hidden,
			);
			if (!titleShown) {
				hide(list);
				hide(list.previousElementSibling);
			}
		}
	}

	// A day drawn after the filter applied
	function filterDay(pair: OlderDay) {
		if (pair.titles === undefined) return;
		hideUnshown(pair.details, pair.titles);
	}

	function apply() {
		for (const element of hidden) element.hidden = false;
		hidden = [];
		if (emptyNote !== null) emptyNote.remove();
		emptyNote = null;
		if (narrowedNow && openBefore === null)
			openBefore = layout.older.map((pair) => pair.details.open);
		if (!narrowedNow) restoreOpen();

		hideUnshown(layout.main, layout.contents);
		let anyShown = layout.newest.entries.some((entry) =>
			shownNow.has(entry.id),
		);
		if (!anyShown) {
			hide(layout.newestSection);
			hide(layout.contents.querySelector(".contents__date"));
		}
		// Older days, judged by ids.
		for (const pair of layout.older) {
			if (olderDayIds(pair).some((id) => shownNow.has(id))) {
				anyShown = true;
				// The newest month draws itself
				const waiting = pair.ids !== null && pair.month !== newestMonth;
				if (narrowedNow || waiting) pair.details.open = true;
			} else {
				if (narrowedNow) pair.details.open = false;
				hide(pair.details);
				hide(pair.row);
			}
		}
		if (!anyShown) {
			const button = el(
				"button",
				{ type: "button", class: "linklike" },
				"Reset",
			);
			button.addEventListener("click", reset);
			emptyNote = el(
				"p",
				{ class: "empty search__empty" },
				"Nothing matches. ",
				button,
			);
			layout.main.prepend(emptyNote);
		}
		layout.onFilter();
	}

	function show(shown: ReadonlySet<string>, narrowed: boolean) {
		shownNow = shown;
		narrowedNow = narrowed;
		apply();
	}

	// Reapply after a month draws
	function refresh() {
		apply();
	}

	return { show, refresh, filterDay };
}
