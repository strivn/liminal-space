// Hides non-matching entries
import { el } from "../dom.ts";
import { hrefId, type OlderDay, olderDayIds } from "../older-day.ts";
import type { Day } from "../types.ts";

type FilterLayout = {
	main: HTMLElement;
	newest: Day;
	newestSection: HTMLElement;
	older: OlderDay[];
	contents: HTMLElement;
	onFilter: () => void;
};

// Ways out of empty lists
type WayOut = { reset: () => void; anyTime: () => void };

function setHidden(element: Element | null | undefined, hidden: boolean) {
	if (!(element instanceof HTMLElement))
		throw new Error("The Feed filter can't hide a missing element");
	// Change only what differs
	if (element.hidden !== hidden) element.hidden = hidden;
}

export function createFeedFilter(layout: FilterLayout, wayOut: WayOut) {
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

	// Entries and contents titles
	function hideUnshown(entries: ParentNode, titles: ParentNode) {
		for (const article of entries.querySelectorAll("article.entry"))
			setHidden(article, !shownNow.has(article.id));
		for (const link of titles.querySelectorAll("li > a"))
			setHidden(link.parentElement, !shownNow.has(hrefId(link)));
		// Empty groups go.
		for (const list of titles.querySelectorAll("ul")) {
			const empty = list.querySelector("li:not([hidden])") === null;
			setHidden(list, empty);
			setHidden(list.previousElementSibling, empty);
		}
	}

	// A day drawn after the filter applied
	function filterDay(pair: OlderDay) {
		if (pair.titles !== undefined) hideUnshown(pair.details, pair.titles);
	}

	function apply() {
		emptyNote?.remove();
		emptyNote = null;
		if (opensDaysNow && openBefore === null)
			openBefore = layout.older.map((pair) => pair.details.open);
		if (!opensDaysNow) restoreOpen();

		hideUnshown(layout.main, layout.contents);
		let anyShown = layout.newest.entries.some((entry) =>
			shownNow.has(entry.id),
		);
		setHidden(layout.newestSection, !anyShown);
		setHidden(layout.contents.querySelector(".contents__date"), !anyShown);
		// Older days, judged by ids.
		for (const pair of layout.older) {
			const shown = olderDayIds(pair).some((id) => shownNow.has(id));
			setHidden(pair.details, !shown);
			setHidden(pair.row, !shown);
			// The newest month draws itself
			const waiting = pair.ids !== null && pair.month !== newestMonth;
			const opens = opensDaysNow || (shown && waiting);
			if (opens && pair.details.open !== shown) pair.details.open = shown;
			if (shown) anyShown = true;
		}
		if (!anyShown) {
			// Reset changes nothing at start
			const act = atStartNow ? wayOut.anyTime : wayOut.reset;
			const click = () => {
				act();
				// New button, else the list
				(emptyNote?.querySelector("button") ?? layout.main).focus();
			};
			const button = el(
				"button",
				{ type: "button", class: "linklike", click },
				atStartNow ? "Show any time" : "Reset",
			);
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

	return { show, refresh: apply, filterDay };
}
