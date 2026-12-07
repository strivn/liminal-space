import { hashIds } from "./contents.ts";
import { el } from "./dom.ts";
import {
	type FeedView,
	isFeedView,
	openingView,
	VIEW_KEYS,
	VIEW_NAMES,
	type View,
} from "./selected.ts";
import type { ShortcutNeeds } from "./shortcuts.ts";

const BOXES: Record<View, string> = {
	selected: "selected-view",
	papers: "digests",
	news: "digests",
	logs: "logs-view",
};

export function createViews(
	owner: boolean,
	holding: (id: string) => FeedView | null,
	onShow: (view: View) => void,
): {
	showOpening: () => void;
	show: (view: View) => void;
	keys: ShortcutNeeds["views"];
} {
	const views: View[] = owner
		? ["selected", "papers", "news", "logs"]
		: ["selected", "papers", "news"];
	const page = document.getElementById("page");
	const menu = document.getElementById("views");
	if (page === null || menu === null)
		throw new Error("index.html has no #page or #views");
	const boxes = new Map<string, HTMLElement>();
	for (const view of views) {
		const box = document.getElementById(BOXES[view]);
		if (box === null) throw new Error(`index.html has no #${BOXES[view]}`);
		boxes.set(BOXES[view], box);
	}
	const links = new Map<View, HTMLAnchorElement>();
	for (const view of views) {
		const link = el(
			"a",
			{
				href: `#${view}`,
				"data-key": VIEW_KEYS[view],
				"aria-keyshortcuts": VIEW_KEYS[view],
			},
			VIEW_NAMES[view],
		);
		links.set(view, link);
		menu.append(el("li", null, link));
	}
	let showing: View | null = null;
	const scrolls = new Map<View, number>();
	document
		.querySelector<HTMLAnchorElement>(".skip-link")
		?.addEventListener("click", (event) => {
			if (showing === null || isFeedView(showing)) return;
			event.preventDefault();
			boxes.get(BOXES[showing])?.focus();
		});

	// Links open their entry's view
	function viewOfHash(): View {
		for (const id of hashIds()) {
			const held = holding(id);
			if (held !== null) return held;
		}
		return openingView(location.hash, owner);
	}

	function show(view: View) {
		if (view === showing) return;
		if (showing !== null && isFeedView(showing))
			scrolls.set(showing, document.documentElement.scrollTop);
		const first = showing === null;
		showing = view;
		for (const [id, box] of boxes)
			box.toggleAttribute("hidden", id !== BOXES[view]);
		page?.classList.toggle("page--selected", view === "selected");
		page?.classList.toggle("page--logs", view === "logs");
		for (const [name, link] of links) {
			if (name === view) link.setAttribute("aria-current", "page");
			else link.removeAttribute("aria-current");
		}
		onShow(view);
		if (!first) document.documentElement.scrollTop = scrolls.get(view) ?? 0;
	}

	window.addEventListener("hashchange", () => show(viewOfHash()));
	return {
		showOpening: () => show(viewOfHash()),
		show: (view: View) => {
			location.hash = `#${view}`;
			show(view);
		},
		keys: views.map((view) => ({
			key: VIEW_KEYS[view],
			show: () => {
				location.hash = `#${view}`;
			},
		})),
	};
}
