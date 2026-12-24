// Hides non-matching entries
import { el } from "./dom.ts";
import { hrefId, type OlderDay, olderDayIds } from "./older-day.ts";
import type { Day } from "./types.ts";

type FilterLayout = {
	main: HTMLElement;
	newest: Day;
	newestSection: HTMLElement;
	older: OlderDay[];
	contents: HTMLElement;
	onFilter: () => void;
};

// Ways out of an empty list
type WayOut = { reset: () => void; anyTime: () => void };

export function createFeedFilter(layout: FilterLayout, wayOut: WayOut) {
	let hidden = new Set<HTMLElement>();
	let openBefore: boolean[] | null = null;
	let emptyNote: HTMLElement | null = null;
	let shownNow: ReadonlySet<string> = new Set();
	let opensDaysNow = false;
	let atStartNow = false;
	const newestMonth = layout.newest.date.slice(0, 7);

	function restoreOpen() {
		const saved = openBefore;
		if (saved === null) return;
		layout.older.forEach((pair, i) => {
			pair.details.open = Boolean(saved[i]);
		});
		openBefore = null;
	}

	// Mark an element to hide
	function hide(element: Element | null | undefined, into: Set<HTMLElement>) {
		if (!(element instanceof HTMLElement))
			throw new Error("The Feed filter can't hide a missing element");
		into.add(element);
	}

	// Hidden after this pass
	function hiddenAfter(item: Element, into: Set<HTMLElement>) {
		if (!(item instanceof HTMLElement)) return false;
		return into.has(item) || (item.hidden && !hidden.has(item));
	}

	// Entries and contents titles
	function hideUnshown(
		entries: ParentNode,
		titles: ParentNode,
		into: Set<HTMLElement>,
	) {
		for (const article of entries.querySelectorAll("article.entry")) {
			if (!shownNow.has(article.id)) hide(article, into);
		}
		for (const link of titles.querySelectorAll("li > a")) {
			if (!shownNow.has(hrefId(link))) hide(link.parentElement, into);
		}
		// Empty groups go.
		for (const list of titles.querySelectorAll("ul")) {
			const titleShown = [...list.children].some(
				(item) => !hiddenAfter(item, into),
			);
			if (!titleShown) {
				hide(list, into);
				hide(list.previousElementSibling, into);
			}
		}
	}

	// A day drawn after the filter applied
	function filterDay(pair: OlderDay) {
		if (pair.titles === undefined) return;
		const into = new Set<HTMLElement>();
		hideUnshown(pair.details, pair.titles, into);
		for (const element of into) {
			if (!element.hidden) element.hidden = true;
			hidden.add(element);
		}
	}

	function apply() {
		const next = new Set<HTMLElement>();
		if (emptyNote !== null) emptyNote.remove();
		emptyNote = null;
		if (opensDaysNow && openBefore === null)
			openBefore = layout.older.map((pair) => pair.details.open);
		if (!opensDaysNow) restoreOpen();

		hideUnshown(layout.main, layout.contents, next);
		let anyShown = layout.newest.entries.some((entry) =>
			shownNow.has(entry.id),
		);
		if (!anyShown) {
			hide(layout.newestSection, next);
			hide(layout.contents.querySelector(".contents__date"), next);
		}
		// Older days, judged by ids.
		for (const pair of layout.older) {
			if (olderDayIds(pair).some((id) => shownNow.has(id))) {
				anyShown = true;
				// The newest month draws itself
				const waiting = pair.ids !== null && pair.month !== newestMonth;
				if ((opensDaysNow || waiting) && !pair.details.open)
					pair.details.open = true;
			} else {
				if (opensDaysNow && pair.details.open) pair.details.open = false;
				hide(pair.details, next);
				hide(pair.row, next);
			}
		}
		// Change only what differs
		for (const element of hidden) {
			if (!next.has(element) && element.hidden) element.hidden = false;
		}
		for (const element of next) {
			if (!hidden.has(element) && !element.hidden) element.hidden = true;
		}
		hidden = next;
		if (!anyShown) {
			const button = el(
				"button",
				{ type: "button", class: "linklike" },
				atStartNow ? "Show any time" : "Reset",
			);
			// Reset changes nothing at start
			const act = atStartNow ? wayOut.anyTime : wayOut.reset;
			button.addEventListener("click", () => {
				act();
				// A new button, else the list
				(emptyNote?.querySelector("button") ?? layout.main).focus();
			});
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

	function show(
		shown: ReadonlySet<string>,
		opensDays: boolean,
		atStart: boolean,
	) {
		shownNow = shown;
		opensDaysNow = opensDays;
		atStartNow = atStart;
		apply();
	}

	// Reapply after a month draws
	function refresh() {
		apply();
	}

	return { show, refresh, filterDay };
}
