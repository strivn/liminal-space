import { el, pageSelection, targetElement } from "./dom.ts";
import { iconSvg } from "./icons.ts";
import { pinReading } from "./pinning.ts";

export const PHONE_QUERY = "(max-width: 599px) and (pointer: coarse)";

export function keyboardInset(
	innerHeight: number,
	viewportHeight: number,
	viewportOffsetTop: number,
): number {
	return Math.max(0, innerHeight - viewportHeight - viewportOffsetTop);
}

const SWIPE_DISTANCE = 80;

// A selection cancels the swipe
export function isReadSwipe(
	dx: number,
	dy: number,
	textSelected: boolean,
): boolean {
	if (textSelected) return false;
	if (dx > -SWIPE_DISTANCE) return false;
	return Math.abs(dy) * 2 < Math.abs(dx);
}

// The bar's bottom without the views
export function placeLine(bar: HTMLElement, views: HTMLElement): number {
	const bottom =
		Number.parseFloat(getComputedStyle(bar).top) + bar.offsetHeight;
	if (!document.documentElement.classList.contains("views-above"))
		return bottom;
	return bottom - views.offsetHeight;
}

// Search sits in the bar's menu on a phone
export function searchInBarMenu(
	search: HTMLElement,
	contents: HTMLElement,
): void {
	const list = contents.querySelector(".contents__list");
	const home = search.parentElement;
	if (list === null || home === null)
		throw new Error("Search has no place to move from or to");
	const homeNext = search.nextElementSibling;
	const phone = window.matchMedia(PHONE_QUERY);
	const place = () => {
		if (phone.matches) list.prepend(search);
		else home.insertBefore(search, homeNext);
	};
	place();
	phone.addEventListener("change", place);
}

const HOLD_MS = 500;
const CLOSE_DISTANCE = 100;

export type PhoneParts = {
	main: HTMLElement;
	bar: HTMLElement;
	contents: HTMLDetailsElement;
	sheet: HTMLDialogElement;
	sheetHandle: HTMLElement;
	dismissSheet: () => void;
	extraSheets?: {
		sheet: HTMLElement;
		handle: HTMLElement;
		dismiss: () => void;
	}[];
};

export function startPhoneGestures(parts: PhoneParts): void {
	const phone = window.matchMedia(PHONE_QUERY);
	let detach: (() => void) | null = null;
	function follow() {
		if (phone.matches && detach === null) detach = attach(parts);
		if (!phone.matches && detach !== null) {
			detach();
			detach = null;
		}
	}
	follow();
	phone.addEventListener("change", follow);
}

function attach(parts: PhoneParts): () => void {
	const controller = new AbortController();
	const signal = controller.signal;
	ringDayInView(parts, signal);
	showViewsOnScrollUp(parts, signal);
	const pinnedRow = pinReading(parts, signal);
	holdForNames(parts.main, signal);
	holdForNames(pinnedRow, signal);
	swipeToMarkRead(parts.main, signal);
	openTitlesOverPage(signal);
	const grip = contentsGrip(parts, signal);
	dragToClose(
		parts.sheetHandle,
		parts.sheet,
		1,
		() => parts.dismissSheet(),
		signal,
	);
	for (const extra of parts.extraSheets ?? []) {
		dragToClose(extra.handle, extra.sheet, 1, () => extra.dismiss(), signal);
	}
	return () => {
		controller.abort();
		grip.remove();
	};
}

// The page stays loaded underneath
function openTitlesOverPage(signal: AbortSignal) {
	document.addEventListener(
		"click",
		(event) => {
			if (!(event.target instanceof Element)) return;
			const link = event.target.closest<HTMLAnchorElement>(".entry__title a");
			if (link === null) return;
			link.target = "_blank";
			link.rel = "noopener";
		},
		{ capture: true, signal: signal },
	);
}

const VIEWS_STEP = 16;
const DRAG_SETTLED_MS = 150;

function showViewsOnScrollUp(parts: PhoneParts, signal: AbortSignal) {
	const covers = [parts.contents, parts.sheet];
	const root = document.documentElement;
	let lastY = window.scrollY;
	let run = 0;
	let scrolledUp = false;
	// True from a drag until the scrolling stops
	let dragged = false;
	let settled: number | undefined;
	const apply = () => {
		const covered = covers.some((cover) => cover.hasAttribute("open"));
		root.classList.toggle("views-above", scrolledUp && !covered);
	};
	window.addEventListener(
		"touchstart",
		() => {
			dragged = false;
		},
		{ passive: true, signal: signal },
	);
	window.addEventListener(
		"touchmove",
		() => {
			dragged = true;
		},
		{ passive: true, signal: signal },
	);
	window.addEventListener(
		"scroll",
		() => {
			// The bounce past either end is not a scroll
			const furthest = Math.max(0, root.scrollHeight - window.innerHeight);
			const y = Math.min(Math.max(0, window.scrollY), furthest);
			const dy = y - lastY;
			lastY = y;
			if (!dragged) {
				run = 0;
				return;
			}
			clearTimeout(settled);
			settled = window.setTimeout(() => {
				dragged = false;
			}, DRAG_SETTLED_MS);
			if (dy === 0) return;
			run = Math.sign(dy) === Math.sign(run) ? run + dy : dy;
			if (run <= -VIEWS_STEP) scrolledUp = true;
			if (run >= VIEWS_STEP) scrolledUp = false;
			apply();
		},
		{ passive: true, signal: signal },
	);
	const observer = new MutationObserver(apply);
	for (const cover of covers)
		observer.observe(cover, { attributes: true, attributeFilter: ["open"] });
	signal.addEventListener("abort", () => {
		clearTimeout(settled);
		observer.disconnect();
		root.classList.remove("views-above");
	});
}

const RING_SLACK = 8;
// Reaches above any page
const RING_ABOVE = 10_000_000;

function ringDayInView(parts: PhoneParts, signal: AbortSignal) {
	const strip = parts.bar.querySelector<HTMLElement>(".phone-bar__strip");
	const days = Array.from(
		parts.main.querySelectorAll<HTMLElement>(".day[data-date]"),
	);
	if (strip === null || days.length === 0) return;
	const ring = (date: string) => {
		strip.dataset.current = date;
		for (const square of strip.querySelectorAll<HTMLElement>(".heatmap__day")) {
			if (square.dataset.date === date)
				square.setAttribute("aria-current", "true");
			else square.removeAttribute("aria-current");
		}
	};
	const reaching = new Set<Element>();
	const watch = () => {
		const line =
			Number.parseFloat(getComputedStyle(parts.bar).top) +
			parts.bar.offsetHeight +
			RING_SLACK;
		const observer = new IntersectionObserver(
			(changes) => {
				for (const change of changes) {
					if (change.isIntersecting) reaching.add(change.target);
					else reaching.delete(change.target);
				}
				let here = days.filter((day) => reaching.has(day)).at(-1);
				if (here === undefined)
					here = days.find((day) => day.checkVisibility());
				if (here !== undefined) ring(here.dataset.date || "");
			},
			{
				rootMargin: `${RING_ABOVE}px 0px ${line - window.innerHeight}px 0px`,
			},
		);
		for (const day of days) observer.observe(day);
		return observer;
	};
	let observer = watch();
	window.addEventListener(
		"resize",
		() => {
			observer.disconnect();
			reaching.clear();
			observer = watch();
		},
		{ signal: signal },
	);
	signal.addEventListener("abort", () => {
		observer.disconnect();
		ring("");
		delete strip.dataset.current;
	});
}

function holdForNames(main: HTMLElement, signal: AbortSignal) {
	let timer: number | undefined;
	let held: HTMLElement | null = null;
	let swallow: { button: HTMLElement; until: number } | null = null;
	const end = () => {
		clearTimeout(timer);
		if (held === null) return;
		held.classList.remove("rail-button--held");
		swallow = { button: held, until: Date.now() + 600 };
		held = null;
	};
	main.addEventListener(
		"pointerdown",
		(event) => {
			if (event.pointerType !== "touch") return;
			const button = targetElement(event).closest<HTMLElement>(".rail-button");
			if (button === null) return;
			timer = window.setTimeout(() => {
				const box = button.getBoundingClientRect();
				button.style.setProperty("--held-x", `${box.left + box.width / 2}px`);
				button.style.setProperty("--held-y", `${box.top - 4}px`);
				button.classList.add("rail-button--held");
				held = button;
			}, HOLD_MS);
		},
		{ signal: signal },
	);
	main.addEventListener("pointerup", end, { signal: signal });
	main.addEventListener("pointercancel", end, { signal: signal });
	signal.addEventListener("abort", end);
	main.addEventListener(
		"click",
		(event) => {
			const dropped = swallow;
			swallow = null;
			if (dropped === null || Date.now() > dropped.until) return;
			if (!dropped.button.contains(targetElement(event))) return;
			event.preventDefault();
			event.stopPropagation();
		},
		{ capture: true, signal: signal },
	);
	main.addEventListener(
		"contextmenu",
		(event) => {
			if (targetElement(event).closest(".rail-button")) event.preventDefault();
		},
		{ signal: signal },
	);
}

function swipeToMarkRead(main: HTMLElement, signal: AbortSignal) {
	let start: {
		pointer: number;
		x: number;
		y: number;
		entry: HTMLElement;
		selected: boolean;
		under: HTMLElement | null;
		top: number;
	} | null = null;
	const settle = () => {
		if (start === null) return;
		start.entry.classList.remove("entry--swiping");
		start.entry.style.removeProperty("--swipe-x");
		start.entry.style.removeProperty("--swipe-y");
		if (start.under !== null) start.under.remove();
		start = null;
	};
	main.addEventListener(
		"pointerdown",
		(event) => {
			settle();
			if (event.pointerType !== "touch") return;
			const body = targetElement(event).closest(".entry__body");
			const entry = targetElement(event).closest<HTMLElement>("article.entry");
			if (body === null || entry === null) return;
			if (readToggleToPress(entry) === null) return;
			start = {
				pointer: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				entry: entry,
				selected: !pageSelection().isCollapsed,
				under: null,
				top: 0,
			};
		},
		{ signal: signal },
	);
	main.addEventListener(
		"pointermove",
		(event) => {
			if (start === null || start.pointer !== event.pointerId) return;
			if (start.selected) return;
			const dx = event.clientX - start.x;
			if (dx >= 0 || Math.abs(event.clientY - start.y) > Math.abs(dx)) {
				start.entry.style.setProperty("--swipe-x", "0px");
				return;
			}
			if (start.under === null) {
				start.top = start.entry.getBoundingClientRect().top;
				start.under = swipeUnder(start.entry);
				start.entry.append(start.under);
				start.entry.classList.add("entry--swiping");
			}
			start.entry.style.setProperty("--swipe-x", `${dx}px`);
			start.entry.style.setProperty(
				"--swipe-y",
				`${event.clientY - start.top}px`,
			);
		},
		{ signal: signal },
	);
	main.addEventListener(
		"pointerup",
		(event) => {
			const begun = start;
			if (begun === null || begun.pointer !== event.pointerId) return;
			settle();
			const selected = begun.selected || !pageSelection().isCollapsed;
			if (
				!isReadSwipe(event.clientX - begun.x, event.clientY - begun.y, selected)
			)
				return;
			const toggle = readToggleToPress(begun.entry);
			if (toggle !== null) toggle.click();
		},
		{ signal: signal },
	);
	main.addEventListener("pointercancel", settle, { signal: signal });
	signal.addEventListener("abort", settle);
}

function readToggleToPress(entry: HTMLElement): HTMLButtonElement | null {
	return (
		entry.querySelector<HTMLButtonElement>(
			'.entry__rail button[data-depth][aria-pressed="true"]',
		) ||
		entry.querySelector<HTMLButtonElement>(".entry__rail button[data-depth]")
	);
}

function swipeUnder(entry: HTMLElement): HTMLElement {
	const under = el("div", { class: "entry__swipe", "aria-hidden": "true" });
	const toggle = readToggleToPress(entry);
	if (toggle === null) return under;
	if (toggle.getAttribute("aria-pressed") === "true") {
		under.append(iconSvg("unread"), "Unread");
		return under;
	}
	const icon = toggle.querySelector("svg");
	if (icon !== null) under.append(icon.cloneNode(true));
	under.append(toggle.getAttribute("aria-label") || "");
	return under;
}

function contentsGrip(parts: PhoneParts, signal: AbortSignal) {
	const grip = el("div", { class: "contents__grip", "aria-hidden": "true" });
	parts.contents.append(grip);
	parts.contents.addEventListener(
		"toggle",
		() => {
			if (!parts.contents.open) return;
			const bottom = parts.bar.getBoundingClientRect().bottom;
			document.documentElement.style.setProperty(
				"--phone-bar-bottom",
				`${bottom}px`,
			);
		},
		{ signal: signal },
	);
	dragToClose(
		grip,
		grip,
		-1,
		() => {
			parts.contents.open = false;
		},
		signal,
	);
	return grip;
}

function dragToClose(
	handle: HTMLElement,
	moved: HTMLElement,
	direction: 1 | -1,
	close: () => void,
	signal: AbortSignal,
) {
	let start: { pointer: number; y: number } | null = null;
	let distance = 0;
	const springBack = () => {
		start = null;
		distance = 0;
		moved.style.removeProperty("translate");
	};
	handle.addEventListener(
		"pointerdown",
		(event) => {
			if (event.pointerType !== "touch") return;
			start = { pointer: event.pointerId, y: event.clientY };
			distance = 0;
			handle.setPointerCapture(event.pointerId);
		},
		{ signal: signal },
	);
	handle.addEventListener(
		"pointermove",
		(event) => {
			if (start === null || start.pointer !== event.pointerId) return;
			distance = Math.max(0, (event.clientY - start.y) * direction);
			moved.style.translate = `0 ${distance * direction}px`;
		},
		{ signal: signal },
	);
	handle.addEventListener(
		"pointerup",
		(event) => {
			if (start === null || start.pointer !== event.pointerId) return;
			const far = distance >= CLOSE_DISTANCE;
			springBack();
			if (far) close();
		},
		{ signal: signal },
	);
	handle.addEventListener("pointercancel", springBack, { signal: signal });
	signal.addEventListener("abort", springBack);
}
