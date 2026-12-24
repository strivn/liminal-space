// Selected draws without the feed

import { announce, NOTICE_MS } from "./dom.ts";
import { SELECTED_TEXT } from "./selected.ts";
import { fetchMarkedPapers } from "./selected-data.ts";
import { createSelectedView, type MarkedPaper } from "./selected-view.ts";
import type { StandoutBoard } from "./standout-board.ts";

export type Selected = {
	load: () => Promise<MarkedPaper[]>;
	draw: () => void;
	holdsTyped: () => boolean;
};

export function createSelected(
	root: HTMLElement,
	address: string,
	// The owner's marks and notes
	board: StandoutBoard | null,
	// A fetch already under way
	early: Promise<MarkedPaper[] | null> | null,
	ready: () => boolean,
): Selected {
	// Read-only until marks arrive
	const marking = () => (ready() ? board : null);
	const view = createSelectedView(root, marking);
	let fetched: MarkedPaper[] | null = null;
	let loading: Promise<MarkedPaper[]> | null = null;
	let failed = false;
	// Ids already fetched for
	const sought = new Set<string>();

	function fetchPapers(asked = fetchMarkedPapers(address)) {
		loading = asked.then((papers) => {
			failed = papers === null;
			if (failed) announce(SELECTED_TEXT.failed, "quiet", NOTICE_MS);
			if (papers !== null) fetched = papers;
			return fetched ?? [];
		});
		return loading;
	}

	function load() {
		return loading ?? fetchPapers(early ?? undefined);
	}

	function fetchThenShow() {
		fetchPapers()
			.then(show)
			.catch((error) => console.error("Selected not drawn:", error));
	}

	function retry() {
		failed = false;
		sought.clear();
		if (fetched === null) view.wait();
		fetchThenShow();
	}

	function show() {
		const onFailure = failed ? retry : null;
		const marks = marking();
		if (fetched === null || marks === null) {
			view.draw(fetched ?? [], onFailure);
			return;
		}
		const entries = new Map(fetched.map((one) => [one.entry.id, one.entry]));
		const papers: MarkedPaper[] = [];
		let missing = false;
		for (const [id, mark] of Object.entries(marks.marks())) {
			if (!mark.date) continue;
			const entry = entries.get(id) ?? marks.entryOf(id);
			if (entry !== undefined)
				papers.push({ entry: entry, date: mark.date, note: mark.note });
			else if (!sought.has(id)) {
				sought.add(id);
				missing = true;
			}
		}
		view.draw(papers, onFailure);
		// Marked on another device
		if (missing) fetchThenShow();
	}

	function draw() {
		if (fetched !== null || failed) show();
		else
			load()
				.then(show)
				.catch((error) => console.error("Selected not drawn:", error));
	}

	board?.onChange(() => {
		if (!root.hidden) draw();
	});

	return { load: load, draw: draw, holdsTyped: view.holdsTyped };
}
