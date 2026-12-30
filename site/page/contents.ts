// Contents sidebar and its links

import { contentsGroups } from "../../shared/entry-groups.ts";
import { withIcon } from "./buttons.ts";
import { readingLine } from "./comments.ts";
import { dayLabel, itemCount, shortDayLabel } from "./days.ts";
import { byId, el, targetElement } from "./dom.ts";
import { iconSvg } from "./icons.ts";
import { hrefId, type OlderDay, olderDayEntries } from "./older-day.ts";
import { type FeedView, feedViewOf, isEntryAddress } from "./selected.ts";
import type { Day, Entry } from "./types.ts";
import { typeset } from "./typeset.ts";

function contentsItem(entry: Entry) {
	const link = el(
		"a",
		{ href: `#${entry.id}`, title: entry.title },
		entry.title,
	);
	if (entry.type === "paper") typeset(link);
	const item = el("li", null, link);
	if (entry.pick === "surprise")
		item.append(" ", el("span", { class: "contents__tag" }, "Surprise"));
	if (entry.ad_hoc === true)
		item.append(
			" ",
			el(
				"span",
				{
					class: "contents__tag contents__tag--icon",
					role: "img",
					"aria-label": "Ad hoc",
					title: "Ad hoc",
				},
				iconSvg("square-kanban-plus"),
			),
		);
	return item;
}

export function contentsTitles(entries: Entry[]) {
	return contentsGroups(entries).map((group) =>
		el(
			"div",
			{ class: "contents__section" },
			el("p", { class: "contents__group" }, group.label),
			el("ul", null, ...group.entries.map(contentsItem)),
		),
	);
}

// Top within 2px of margin
function atTop(details: HTMLElement) {
	const margin = parseFloat(getComputedStyle(details).scrollMarginTop) || 0;
	return Math.abs(details.getBoundingClientRect().top - margin) <= 2;
}

// Counts the shown view's entries
export function countDays(
	box: HTMLElement,
	newest: Day,
	older: OlderDay[],
	view: FeedView,
) {
	const items = (entries: { id: string; type: string }[]) =>
		itemCount(entries.filter((entry) => feedViewOf(entry) === view).length);
	const total = box.querySelector(".contents__count");
	if (total !== null) total.textContent = ` · ${items(newest.entries)}`;
	for (const pair of older) {
		const count = items(olderDayEntries(pair));
		const heading = pair.details.querySelector(".day__count");
		if (heading !== null) heading.textContent = ` · ${count}`;
		if (pair.row)
			pair.row.textContent = `${shortDayLabel(pair.day.date)} · ${count}`;
	}
}

function contentsDay(
	day: Day,
	details: HTMLDetailsElement,
	first: () => void,
	broughtUp: () => void,
): [HTMLButtonElement, HTMLDivElement] {
	const row = el("button", {
		type: "button",
		class: "contents__day",
		"aria-expanded": "false",
	});
	const titles = el(
		"div",
		{ class: "contents__day-titles", hidden: "" },
		...contentsTitles(day.entries),
	);

	row.addEventListener("click", () => {
		if (details.open && atTop(details)) {
			details.open = false;
			return;
		}
		first();
		details.open = true;
		broughtUp();
		details.scrollIntoView({ block: "start" });
	});
	// The details element decides
	details.addEventListener("toggle", () => {
		row.setAttribute("aria-expanded", String(details.open));
		titles.hidden = !details.open;
	});
	return [row, titles];
}

export function renderContents(
	newest: Day,
	older: OlderDay[],
	bringFirst: (pair: OlderDay) => void,
): HTMLDetailsElement {
	const collapse = withIcon(
		el("button", {
			type: "button",
			class: "contents__collapse",
			hidden: "",
			click: () => {
				for (const pair of older) pair.details.open = false;
			},
		}),
		"Collapse all",
	);
	for (const pair of older) {
		pair.details.addEventListener("toggle", () => {
			collapse.hidden = !older.some((other) => other.details.open);
		});
	}

	const list = el(
		"div",
		{ class: "contents__list" },
		el("div", { class: "contents__top" }, collapse),
		el(
			"div",
			{ class: "contents__newest" },
			el("p", { class: "contents__date" }, dayLabel(newest.date)),
			...contentsTitles(newest.entries),
		),
	);
	const box = el(
		"details",
		{ class: "contents__box" },
		el(
			"summary",
			{ class: "contents__summary" },
			// Phone shows only the icon
			iconSvg("menu", "contents__icon"),
			el("span", { class: "contents__name" }, "Contents"),
			// Phones can hide the count
			el("span", { class: "contents__count" }),
		),
		list,
	);
	const WIDE = window.matchMedia("(min-width: 1080px)");
	const closeIfNarrow = () => {
		if (!WIDE.matches) box.open = false;
	};
	for (const pair of older) {
		const [row, titles] = contentsDay(
			pair.day,
			pair.details,
			() => bringFirst(pair),
			closeIfNarrow,
		);
		pair.row = row;
		pair.titles = titles;
		// One box per day
		list.append(el("div", { class: "contents__older" }, row, titles));
	}

	// Open sidebar on wide windows
	function fitWidth() {
		box.open = WIDE.matches;
	}
	fitWidth();
	WIDE.addEventListener("change", fitWidth);

	// Fold the list before jumping
	box.addEventListener("click", (event) => {
		if (targetElement(event).closest("a")) closeIfNarrow();
	});

	byId("contents").append(box);
	return box;
}

function stuckHeadingsBottom(link: Element, list: Element) {
	const label = link
		.closest(".contents__section")
		?.querySelector(".contents__group");
	if (!label) return 0;
	const style = getComputedStyle(label);
	if (style.position !== "sticky") return 0;
	const inset = parseFloat(getComputedStyle(list).paddingTop);
	return inset + parseFloat(style.top) + label.getBoundingClientRect().height;
}

// Marks the entry being read
export function trackCurrent(box: HTMLElement) {
	const list = box.querySelector(".contents__list");
	let linkById = new Map<string, HTMLAnchorElement>();
	let entries: HTMLElement[] = [];
	function collect() {
		linkById = new Map<string, HTMLAnchorElement>();
		for (const link of box.querySelectorAll("a"))
			linkById.set(hrefId(link), link);
		entries = Array.from(
			document.querySelectorAll<HTMLElement>("main article.entry"),
		);
	}
	collect();
	let current: HTMLAnchorElement | null = null;
	let jumpedTo: { entry: HTMLElement; landedTop: number | null } | null = null;

	function jump(entry: HTMLElement | null) {
		if (!entry || !linkById.has(entry.id)) return;
		const held: { entry: HTMLElement; landedTop: number | null } = {
			entry: entry,
			landedTop: null,
		};
		jumpedTo = held;
		update();
		// Note where the jump lands
		document.fonts.ready.then(() => {
			requestAnimationFrame(() => {
				held.landedTop = entry.getBoundingClientRect().top;
			});
		});
	}

	// Held entry until scrolled away
	function heldEntry() {
		if (jumpedTo === null) return null;
		// A hidden entry isn't held
		if (jumpedTo.entry.closest("[hidden]")) {
			jumpedTo = null;
			return null;
		}
		if (jumpedTo.landedTop === null) return jumpedTo.entry;
		const moved = Math.abs(
			jumpedTo.entry.getBoundingClientRect().top - jumpedTo.landedTop,
		);
		if (moved > 1) {
			jumpedTo = null;
			return null;
		}
		return jumpedTo.entry;
	}

	function titleTop(entry: Element) {
		const title = entry.querySelector(".entry__title");
		if (title === null) throw new Error(`Entry ${entry.id} has no title`);
		return title.getBoundingClientRect().top;
	}

	// Chrome lays out closed details
	function unfoldedEntries() {
		return entries.filter(
			(entry) => !entry.closest("[hidden], details:not([open])"),
		);
	}

	function update() {
		const visible = unfoldedEntries();
		const first = visible[0];
		const last = visible[visible.length - 1];
		// Both missing: no entry visible
		if (first === undefined || last === undefined) return;
		let found = heldEntry();
		if (found === null) {
			const scrollRange =
				document.documentElement.scrollHeight - window.innerHeight;
			const line = readingLine(
				window.innerHeight,
				scrollRange,
				window.scrollY,
				titleTop(last),
			);
			found = first;
			// 1px slack for sub-pixel rounding
			for (const entry of visible) {
				if (titleTop(entry) <= line + 1) found = entry;
			}
		}
		const link = linkById.get(found.id) || null;
		if (link === current) return;
		if (current) current.removeAttribute("aria-current");
		if (link) {
			link.setAttribute("aria-current", "true");
			keepInSidebarView(link);
		}
		current = link;
	}

	// Scroll only the list
	function keepInSidebarView(link: Element) {
		if (list === null) throw new Error("The contents have no day list");
		if (list.scrollHeight <= list.clientHeight) return;
		if (link.getClientRects().length === 0) return;
		const listBox = list.getBoundingClientRect();
		const linkBox = link.getBoundingClientRect();
		const top = listBox.top + stuckHeadingsBottom(link, list);
		if (linkBox.top < top) list.scrollTop -= top - linkBox.top;
		if (linkBox.bottom > listBox.bottom)
			list.scrollTop += linkBox.bottom - listBox.bottom;
	}

	// A repeated click still counts
	box.addEventListener("click", (event) => {
		const link = targetElement(event).closest("a");
		if (link) jump(document.getElementById(hrefId(link)));
	});
	window.addEventListener("hashchange", () => jump(hashTarget()));
	// Scroll fires once per frame
	window.addEventListener("scroll", update, { passive: true });
	// Arrow keys step through entries
	document.addEventListener("keydown", (event) => {
		if (event.defaultPrevented) return;
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
		if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
			return;
		// Panels and boxes keep arrows
		if (
			targetElement(event).closest("textarea, input, select, [contenteditable]")
		)
			return;
		if (document.querySelector("dialog[open]")) return;
		update();
		const visible = unfoldedEntries();
		const index = visible.findIndex(
			(entry) => linkById.get(entry.id) === current,
		);
		if (index === -1) return;
		let next = visible[index + 1];
		if (event.key === "ArrowLeft") next = visible[index - 1];
		if (!next) return;
		event.preventDefault();
		// Unchanged hash needs direct jump
		if (hashTarget() === next) {
			jump(next);
			next.scrollIntoView({ block: "start" });
			return;
		}
		location.hash = next.id;
	});
	// Re-show links marked while folded
	let updating = false;
	const updateNextFrame = () => {
		if (updating) return;
		updating = true;
		requestAnimationFrame(() => {
			updating = false;
			update();
			if (current) keepInSidebarView(current);
		});
	};
	for (const details of document.querySelectorAll("main details"))
		details.addEventListener("toggle", updateNextFrame);
	jump(hashTarget());
	update();
	return { update: update, collect: collect };
}

// Hash as written, then decoded
export function hashIds(): string[] {
	const raw = location.hash.slice(1);
	if (!raw) return [];
	let decoded = raw;
	try {
		decoded = decodeURIComponent(raw);
	} catch {
		// Keep the raw hash
	}
	return [raw, decoded];
}

export function hashTarget() {
	for (const id of hashIds()) {
		const found = document.getElementById(id);
		if (found) return found;
	}
	return null;
}

// Reload starts at the top
export function startReloadAtTop() {
	if (!window.navigation || !navigation.activation) return;
	if (navigation.activation.navigationType !== "reload") return;
	history.scrollRestoration = "manual";
	// Back restores the place
	window.addEventListener("pagehide", () => {
		history.scrollRestoration = "auto";
	});
	// A view's name stays
	if (isEntryAddress(location.hash))
		history.replaceState(null, "", location.pathname + location.search);
	// Chrome restores before DOMContentLoaded
	document.addEventListener("DOMContentLoaded", () => window.scrollTo(0, 0), {
		once: true,
	});
}

export function openPermalink() {
	const target = hashTarget();
	if (!target) return;
	const day = target.closest("details");
	if (day) day.open = true;
	target.scrollIntoView({ block: "start" });
}
