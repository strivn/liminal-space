// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	PLACE_MAX_AGE_MS,
	parsePlace,
	placeScrollTop,
	readingPlace,
	refreshKeepingPlace,
	reloadAtTop,
	restoreReadingPlace,
	savePlace,
	startSavingPlace,
} from "../../site/page/reading-place.ts";
import { isEntryAddress } from "../../site/page/selected.ts";

const BAR = 56;

// Shrunk is how far the page above the entries has shrunk
const view = { scrollY: 0, shrunk: 0 };

function entriesAt(scrollY: number) {
	return ["a", "b", "c"].map((id, index) => ({
		id: id,
		top: index * 520 - view.shrunk - scrollY,
		bottom: index * 520 + 500 - view.shrunk - scrollY,
	}));
}

function pageAt(scrollY: number, present = ["a", "b", "c"]) {
	view.scrollY = scrollY;
	view.shrunk = 0;
	const main = document.createElement("main");
	for (const id of present) {
		const article = document.createElement("article");
		article.className = "entry";
		article.id = id;
		article.getBoundingClientRect = () => {
			const box = entriesAt(view.scrollY).find((one) => one.id === id);
			if (box === undefined) throw new Error("no box");
			return {
				top: box.top,
				bottom: box.bottom,
				height: box.bottom - box.top,
			} as DOMRect;
		};
		main.append(article);
	}
	document.body.replaceChildren(main);
	scrollWindowTo(scrollY);
	return main;
}

function scrollWindowTo(scrollY: number) {
	view.scrollY = scrollY;
	Object.defineProperty(window, "scrollY", {
		value: scrollY,
		configurable: true,
	});
}

type WatchedResize = { callback: () => void; watching: boolean };
const watchers: WatchedResize[] = [];

class StandInResizeObserver {
	watched: WatchedResize;
	constructor(callback: () => void) {
		this.watched = { callback: callback, watching: false };
		watchers.push(this.watched);
	}
	observe() {
		this.watched.watching = true;
	}
	disconnect() {
		this.watched.watching = false;
	}
}

// The page changes height and the browser tells the observers
function pageAboveShrinksBy(pixels: number) {
	view.shrunk += pixels;
	for (const watcher of watchers) if (watcher.watching) watcher.callback();
}

function entryUnderBar(id: string, barBottom = BAR) {
	const box = entriesAt(view.scrollY).find((entry) => entry.id === id);
	if (box === undefined) throw new Error(`no entry ${id}`);
	return barBottom - box.top;
}

function openedAs(navigationType: string) {
	Object.defineProperty(window, "navigation", {
		value: { activation: { navigationType: navigationType } },
		configurable: true,
	});
}

let scrolled: ReturnType<typeof vi.spyOn>;
let stopSaving: AbortController;

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	history.replaceState(null, "", "/");
	watchers.length = 0;
	stopSaving = new AbortController();
	scrolled = vi
		.spyOn(window, "scrollTo")
		.mockImplementation((_x, y) => scrollWindowTo(y));
});

afterEach(() => {
	stopSaving.abort();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function readAt(scrollY: number) {
	vi.useFakeTimers();
	const main = pageAt(0);
	const keepPlace = startSavingPlace(main, () => BAR, stopSaving.signal);
	view.scrollY = scrollY;
	window.dispatchEvent(new Event("scroll"));
	vi.advanceTimersByTime(200);
	return keepPlace;
}

function tapTitleOf(id: string) {
	const article = document.getElementById(id);
	if (article === null) throw new Error(`no entry ${id}`);
	const title = document.createElement("h3");
	title.className = "entry__title";
	const link = document.createElement("a");
	link.href = "https://example.org/paper.pdf";
	title.append(link);
	article.append(title);
	link.addEventListener("click", (event) => event.preventDefault());
	link.click();
}

function comeBackAs(navigationType: string) {
	// Layout shifts during unload
	view.scrollY += 26;
	window.dispatchEvent(new Event("pagehide"));
	openedAs(navigationType);
	pageAt(0);
}

describe("the reading place", () => {
	test("the reading place is the entry at the top of the screen and how far into it the reader has scrolled", () => {
		// b spans -180 to 320
		expect(readingPlace(entriesAt(700), BAR, 1)).toEqual({
			entryId: "b",
			offset: 236,
			savedAt: 1,
		});
		// Header pushes offset negative
		const belowHeader = [{ id: "a", top: 200, bottom: 700 }];
		expect(readingPlace(belowHeader, BAR, 1)).toEqual({
			entryId: "a",
			offset: BAR - 200,
			savedAt: 1,
		});
	});

	test("restoring a reading place scrolls the same point of its entry back under the bar, stopping at the top of the page", () => {
		const scrollY = 700;
		const saved = readingPlace(entriesAt(scrollY), BAR, 1);
		if (saved === null) throw new Error("no place");
		expect(placeScrollTop(saved, 520, 0, BAR)).toBe(scrollY);
		// Clamped at the top
		expect(placeScrollTop({ ...saved, offset: -144 }, 0, 0, BAR)).toBe(0);
	});

	test("coming back from a link restores the place", () => {
		readAt(700);
		comeBackAs("traverse");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(true);
		expect(scrolled).toHaveBeenCalledWith(0, 700);
	});

	test("opening the app again restores the place", () => {
		readAt(700);
		comeBackAs("push");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(true);
		expect(scrolled).toHaveBeenCalledWith(0, 700);
	});

	test("the Refresh button restores the place", () => {
		const keepPlace = readAt(700);
		const reload = vi.fn();
		refreshKeepingPlace(keepPlace, reload);
		expect(reload).toHaveBeenCalledOnce();
		comeBackAs("reload");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(true);
		expect(scrolled).toHaveBeenCalledWith(0, 700);
	});

	test("a plain reload starts at the top", () => {
		readAt(700);
		comeBackAs("reload");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(false);
		expect(scrolled).not.toHaveBeenCalled();
	});

	test("a reload after leaving by a paper's title restores the place", () => {
		readAt(700);
		tapTitleOf("b");
		comeBackAs("reload");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(true);
		expect(scrolled).toHaveBeenCalledWith(0, 700);
	});

	test("the mark a title tap leaves is used once: the next plain reload starts at the top", () => {
		readAt(700);
		tapTitleOf("b");
		comeBackAs("reload");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(true);
		scrolled.mockClear();
		comeBackAs("reload");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(false);
		expect(scrolled).not.toHaveBeenCalled();
	});

	test("a reload for a new day starts at the top, even after leaving by a paper's title", () => {
		readAt(700);
		tapTitleOf("b");
		const reload = vi.fn();
		reloadAtTop(reload);
		expect(reload).toHaveBeenCalledOnce();
		comeBackAs("reload");
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(false);
		expect(scrolled).not.toHaveBeenCalled();
	});

	test("opening a permalink goes to its entry, not the saved place", () => {
		readAt(700);
		comeBackAs("navigate");
		expect(restoreReadingPlace(() => BAR, true, Date.now())).toBe(false);
		expect(scrolled).not.toHaveBeenCalled();
	});

	test("going Back restores the reading place even when the address holds an entry's permalink", () => {
		readAt(700);
		comeBackAs("traverse");
		expect(restoreReadingPlace(() => BAR, true, Date.now())).toBe(true);
		expect(scrolled).toHaveBeenCalledWith(0, 700);
	});

	test("the restored place keeps its entry under the bar while the page above it changes height, for the 3 seconds it is held", () => {
		readAt(700);
		comeBackAs("traverse");
		vi.stubGlobal("ResizeObserver", StandInResizeObserver);
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(true);
		const saved = entryUnderBar("b");
		expect(saved).toBe(236);
		// Page above loses 500 px
		pageAboveShrinksBy(500);
		expect(entryUnderBar("b")).toBe(saved);
		vi.advanceTimersByTime(3000);
		// Released: the page is left alone
		pageAboveShrinksBy(300);
		expect(entryUnderBar("b")).toBe(saved + 300);
	});

	test("the restored place stays under the bar when the bar's bottom changes while it is held", () => {
		readAt(700);
		comeBackAs("traverse");
		vi.stubGlobal("ResizeObserver", StandInResizeObserver);
		let barBottom = BAR;
		expect(restoreReadingPlace(() => barBottom, false, Date.now())).toBe(true);
		const saved = entryUnderBar("b", barBottom);
		// The bar grows a row while the page above shrinks
		barBottom = BAR + 44;
		pageAboveShrinksBy(100);
		expect(entryUnderBar("b", barBottom)).toBe(saved);
	});

	test("an address naming a view (#selected, #papers, #news, #logs) restores the saved place, as an address without one does", () => {
		readAt(700);
		comeBackAs("push");
		for (const hash of ["", "#selected", "#papers", "#news", "#logs"]) {
			history.replaceState(null, "", `/${hash}`);
			scrolled.mockClear();
			const restored = restoreReadingPlace(
				() => BAR,
				isEntryAddress(location.hash),
				Date.now(),
			);
			expect(restored, `address "${hash}"`).toBe(true);
			expect(scrolled).toHaveBeenCalledWith(0, 700);
		}
		history.replaceState(null, "", "/#arxiv:2610.00001");
		expect(
			restoreReadingPlace(() => BAR, isEntryAddress(location.hash), Date.now()),
		).toBe(false);
	});

	test("a place older than 30 minutes is not restored", () => {
		readAt(700);
		comeBackAs("traverse");
		const later = Date.now() + PLACE_MAX_AGE_MS;
		expect(restoreReadingPlace(() => BAR, false, later + 1)).toBe(false);
		expect(restoreReadingPlace(() => BAR, false, later)).toBe(true);
	});

	test("a place on an entry no longer on the page is not restored", () => {
		savePlace(pageAt(700), BAR, Date.now());
		openedAs("traverse");
		pageAt(0, ["a", "c"]);
		expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(false);
		expect(scrolled).not.toHaveBeenCalled();
	});

	test("a saved reading place that is malformed or misses a field is ignored", () => {
		const good = { entryId: "b", offset: 156, savedAt: 1 };
		expect(parsePlace(JSON.stringify(good))).toEqual(good);
		const bad = [
			null,
			"not json",
			"null",
			"[]",
			JSON.stringify({ ...good, entryId: "" }),
			JSON.stringify({ ...good, entryId: 7 }),
			JSON.stringify({ ...good, offset: "156" }),
			JSON.stringify({ ...good, offset: null }),
			JSON.stringify({ ...good, savedAt: "now" }),
			'{"entryId":"b","offset":156}',
		];
		for (const raw of bad) expect(parsePlace(raw), String(raw)).toBeNull();
	});
});

test("with the browser's storage blocked, no place is restored and the page still starts", () => {
	pageAt(0);
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});
	expect(restoreReadingPlace(() => BAR, false, Date.now())).toBe(false);
});
