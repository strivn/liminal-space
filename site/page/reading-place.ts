import { reloadPage } from "./owner.ts";

type ReadingPlace = { entryId: string; offset: number; savedAt: number };

export const PLACE_MAX_AGE_MS = 30 * 60 * 1000;

export function readingPlace(
	entries: { id: string; top: number; bottom: number }[],
	barBottom: number,
	now: number,
): ReadingPlace | null {
	const here = entries.find((entry) => entry.bottom > barBottom);
	if (here === undefined) return null;
	return { entryId: here.id, offset: barBottom - here.top, savedAt: now };
}

export function placeScrollTop(
	place: ReadingPlace,
	entryTop: number,
	scrollY: number,
	barBottom: number,
): number {
	return Math.max(0, entryTop + scrollY + place.offset - barBottom);
}

function restoresPlace(
	navigationType: string,
	keepsPlace: boolean,
	hasPermalink: boolean,
	place: ReadingPlace | null,
	now: number,
): boolean {
	if (place === null) return false;
	if (hasPermalink && navigationType !== "traverse") return false;
	if (now - place.savedAt > PLACE_MAX_AGE_MS) return false;
	if (navigationType === "reload") return keepsPlace;
	return (
		navigationType === "traverse" ||
		navigationType === "push" ||
		navigationType === "replace"
	);
}

const placeKey = () => `liminal-space:reading-place:${location.pathname}`;
const REFRESH_KEY = "liminal-space:refresh-asked";
const LEFT_KEY = "liminal-space:left-by-title";
const SETTLE_MS = 200;

export function parsePlace(raw: string | null): ReadingPlace | null {
	if (raw === null) return null;
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null) return null;
	const { entryId, offset, savedAt } = value as Record<string, unknown>;
	if (typeof entryId !== "string" || entryId === "") return null;
	if (typeof offset !== "number" || !Number.isFinite(offset)) return null;
	if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return null;
	return { entryId: entryId, offset: offset, savedAt: savedAt };
}

function measuredPlace(
	main: HTMLElement,
	barBottom: number,
	now: number,
): ReadingPlace | null {
	for (const article of main.querySelectorAll("article.entry[id]")) {
		const box = article.getBoundingClientRect();
		if (box.height > 0 && box.bottom > barBottom)
			return readingPlace(
				[{ id: article.id, top: box.top, bottom: box.bottom }],
				barBottom,
				now,
			);
	}
	return null;
}

function storePlace(place: ReadingPlace): void {
	try {
		localStorage.setItem(placeKey(), JSON.stringify(place));
	} catch {
		// Place is lost
	}
}

export function savePlace(
	main: HTMLElement,
	barBottom: number,
	now: number,
): void {
	const place = measuredPlace(main, barBottom, now);
	if (place !== null) storePlace(place);
}

export function startSavingPlace(
	main: HTMLElement,
	barBottom: () => number,
	signal: AbortSignal = new AbortController().signal,
): () => void {
	let latest: ReadingPlace | null = null;
	const measure = () => {
		latest = measuredPlace(main, barBottom(), Date.now()) ?? latest;
	};
	const write = () => {
		if (latest !== null) storePlace(latest);
	};
	let settling: ReturnType<typeof setTimeout> | undefined;
	window.addEventListener(
		"scroll",
		() => {
			clearTimeout(settling);
			settling = setTimeout(measure, SETTLE_MS);
		},
		{ passive: true, signal: signal },
	);
	main.addEventListener(
		"click",
		(event) => {
			if (!(event.target instanceof Element)) return;
			if (event.target.closest(".entry__title a") === null) return;
			try {
				localStorage.setItem(LEFT_KEY, String(Date.now()));
			} catch {
				// Reload starts at the top
			}
		},
		{ signal: signal },
	);
	window.addEventListener("pagehide", write, { signal: signal });
	document.addEventListener(
		"visibilitychange",
		() => {
			if (document.visibilityState === "hidden") write();
		},
		{ signal: signal },
	);
	measure();
	return () => {
		measure();
		write();
	};
}

export function refreshKeepingPlace(
	keepPlace: () => void,
	reload: () => void = reloadPage,
): void {
	keepPlace();
	try {
		sessionStorage.setItem(REFRESH_KEY, "1");
	} catch {
		// Refresh starts at the top
	}
	reload();
}

// Nothing restores the old place
export function reloadAtTop(
	reload: () => void = () => location.reload(),
): void {
	try {
		localStorage.removeItem(LEFT_KEY);
	} catch {
		// No storage, no mark
	}
	reload();
}

function takeRefreshMark(): boolean {
	try {
		const asked = sessionStorage.getItem(REFRESH_KEY) !== null;
		sessionStorage.removeItem(REFRESH_KEY);
		return asked;
	} catch {
		return false;
	}
}

function takeLeftMark(now: number): boolean {
	try {
		const left = Number(localStorage.getItem(LEFT_KEY));
		localStorage.removeItem(LEFT_KEY);
		return left > 0 && now - left <= PLACE_MAX_AGE_MS;
	} catch {
		return false;
	}
}

function placeTarget(
	place: ReadingPlace,
	barBottom: () => number,
): number | null {
	const entry = document.getElementById(place.entryId);
	if (entry === null) return null;
	const box = entry.getBoundingClientRect();
	if (box.height === 0) return null;
	return placeScrollTop(place, box.top, window.scrollY, barBottom());
}

export function restoreReadingPlace(
	barBottom: () => number,
	hasPermalink: boolean,
	now: number,
): boolean {
	const refreshAsked = takeRefreshMark();
	const leftByTitle = takeLeftMark(now);
	let place: ReadingPlace | null = null;
	try {
		place = parsePlace(localStorage.getItem(placeKey()));
	} catch {
		// No storage, no place
	}
	const navigationType = window.navigation?.activation?.navigationType ?? "";
	const keepsPlace = refreshAsked || leftByTitle;
	if (!restoresPlace(navigationType, keepsPlace, hasPermalink, place, now))
		return false;
	if (place === null) return false;
	const target = placeTarget(place, barBottom);
	if (target === null) return false;
	window.scrollTo(0, target);
	holdPlace(place, barBottom);
	return true;
}

const HOLD_MS = 3000;

function holdPlace(place: ReadingPlace, barBottom: () => number): void {
	if (typeof ResizeObserver === "undefined") return;
	const observer = new ResizeObserver(() => {
		const target = placeTarget(place, barBottom);
		if (target !== null && Math.abs(window.scrollY - target) > 1)
			window.scrollTo(0, target);
	});
	const stop = new AbortController();
	const release = () => {
		observer.disconnect();
		stop.abort();
	};
	for (const type of ["wheel", "touchstart", "keydown", "pointerdown"])
		window.addEventListener(type, release, {
			once: true,
			passive: true,
			signal: stop.signal,
		});
	setTimeout(release, HOLD_MS);
	observer.observe(document.documentElement);
}
