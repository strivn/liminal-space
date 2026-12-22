import { el, targetElement } from "./dom.ts";

export type PostBox = {
	key: string;
	titleBottom: number;
	top: number;
	bottom: number;
	rowTop: number;
};

// Topmost post on screen
export function postInFocus(
	posts: PostBox[],
	barBottom: number,
): number | null {
	const index = posts.findIndex((post) => post.bottom > barBottom);
	return index === -1 ? null : index;
}

export function pinnedTitleOffset(
	postBottom: number,
	barBottom: number,
	height: number,
): number {
	return Math.min(0, postBottom - (barBottom + height));
}

export function pinnedRow(
	post: PostBox | null,
	rowTop: number,
	viewportHeight: number,
	rowHeight: number,
): boolean {
	const spot = viewportHeight - rowHeight;
	return post !== null && post.titleBottom <= spot && rowTop > spot;
}

export function slidesIn(
	previous: string | null,
	next: string | null,
	rowTop: number,
	viewportHeight: number,
): boolean {
	return next !== null && next !== previous && rowTop > viewportHeight;
}

// Reaches above any page
const BAND_ABOVE = 10_000_000;
const SLIDE_MS = 150;

type PinParts = { main: HTMLElement; bar: HTMLElement };

export type PinnedCopies = {
	title: HTMLElement;
	row: HTMLElement;
	entry: () => HTMLElement | null;
};

function measure(article: HTMLElement): PostBox {
	const box = article.getBoundingClientRect();
	const title = article.querySelector(".entry__title");
	const rail = article.querySelector(".entry__rail");
	return {
		key: article.id,
		titleBottom:
			title === null ? box.top : title.getBoundingClientRect().bottom,
		top: box.top,
		bottom: box.bottom,
		rowTop: rail === null ? box.bottom : rail.getBoundingClientRect().top,
	};
}

export function pinReading(parts: PinParts, signal: AbortSignal): PinnedCopies {
	const title = el("div", {
		class: "pinned-title",
		"aria-hidden": "true",
		hidden: "",
	});
	title.inert = true;
	const text = el("span", { class: "pinned-title__text" });
	title.append(text);
	const row = el("div", {
		class: "pinned-row",
		"aria-hidden": "true",
		hidden: "",
	});
	document.body.append(title, row);

	const tracked = new Set<Element>();
	let line = 0;
	let titleHeight = 0;
	let rowHeight = 0;
	let focused: HTMLElement | null = null;
	let place = Number.NaN;
	let shown: string | null = null;
	let following: MutationObserver | null = null;

	const articles = () =>
		Array.from(parts.main.querySelectorAll<HTMLElement>("article.entry"));

	const copyRail = (rail: Element) => {
		const copy = rail.cloneNode(true);
		if (!(copy instanceof HTMLElement)) return;
		for (const control of copy.querySelectorAll("button, a"))
			control.setAttribute("tabindex", "-1");
		const scrolled = row.firstElementChild?.scrollLeft ?? 0;
		row.replaceChildren(copy);
		copy.scrollLeft = scrolled;
	};

	const hideRow = () => {
		following?.disconnect();
		following = null;
		row.hidden = true;
		shown = null;
	};

	const pinRow = (post: PostBox, rail: Element) => {
		if (shown === post.key) return;
		const slides = slidesIn(shown, post.key, post.rowTop, window.innerHeight);
		following?.disconnect();
		copyRail(rail);
		following = new MutationObserver(() => copyRail(rail));
		following.observe(rail, {
			subtree: true,
			childList: true,
			attributes: true,
			characterData: true,
		});
		row.hidden = false;
		shown = post.key;
		if (slides && !matchMedia("(prefers-reduced-motion: reduce)").matches)
			row.animate([{ translate: "0 100%" }, { translate: "0 0" }], {
				duration: SLIDE_MS,
				easing: "cubic-bezier(0.2, 0, 0.2, 1)",
			});
	};

	const follow = () => {
		if (focused === null) return;
		const post = measure(focused);
		const onScreen = post.titleBottom > line;
		if (title.hidden !== onScreen) title.hidden = onScreen;
		const next = line + pinnedTitleOffset(post.bottom, line, titleHeight);
		if (next !== place) {
			place = next;
			title.style.transform = `translateY(${place}px)`;
		}
		const rail = focused.querySelector(".entry__rail");
		if (
			rail !== null &&
			pinnedRow(post, post.rowTop, window.innerHeight, rowHeight)
		)
			pinRow(post, rail);
		else if (shown !== null) hideRow();
	};

	const choose = () => {
		const found = articles();
		const index = postInFocus(found.map(measure), line);
		const next = index === null ? null : (found[index] ?? null);
		if (next !== focused) {
			focused = next;
			place = Number.NaN;
			fillTitle();
			if (focused === null) hideRow();
		}
		follow();
	};

	const fillTitle = () => {
		title.hidden = focused === null;
		if (focused === null) return;
		const source = focused.querySelector(".entry__title");
		if (source === null) return;
		text.replaceChildren(
			...Array.from(source.childNodes, (node) => node.cloneNode(true)),
		);
		titleHeight = title.offsetHeight;
	};

	const observe = (bottom: number) => {
		const observer = new IntersectionObserver(choose, {
			rootMargin: `${BAND_ABOVE}px 0px ${-bottom}px 0px`,
			threshold: [0, 1],
		});
		for (const target of tracked) observer.observe(target);
		return observer;
	};
	// Crossings at bar and row
	const watch = () => {
		line =
			Number.parseFloat(getComputedStyle(parts.bar).top) +
			parts.bar.offsetHeight;
		rowHeight = Number.parseFloat(getComputedStyle(row).height);
		return [observe(window.innerHeight - line), observe(rowHeight)];
	};
	const unwatch = () => {
		for (const observer of observers) observer.disconnect();
	};
	const track = (article: HTMLElement) => {
		tracked.add(article);
		const heading = article.querySelector(".entry__title");
		if (heading !== null) tracked.add(heading);
	};
	for (const article of articles()) track(article);
	let observers = watch();

	const arrivals = new MutationObserver((records) => {
		let added = false;
		for (const record of records) {
			for (const node of record.addedNodes) {
				if (!(node instanceof Element)) continue;
				const found = node.matches("article.entry")
					? [node]
					: Array.from(node.querySelectorAll("article.entry"));
				for (const article of found) {
					if (!(article instanceof HTMLElement)) continue;
					track(article);
					added = true;
				}
			}
		}
		if (!added) return;
		unwatch();
		observers = watch();
	});
	arrivals.observe(parts.main, { childList: true, subtree: true });

	row.addEventListener(
		"click",
		(event) => {
			const pressed = targetElement(event).closest("button");
			if (pressed === null || focused === null) return;
			const index = Array.from(row.querySelectorAll("button")).indexOf(pressed);
			focused
				.querySelectorAll<HTMLElement>(".entry__rail button")
				[index]?.click();
		},
		{ signal: signal },
	);

	window.addEventListener("scroll", follow, { passive: true, signal: signal });
	const remeasure = () => {
		unwatch();
		observers = watch();
		choose();
	};
	window.addEventListener("resize", remeasure, { signal: signal });
	// The views move the bar
	const barMoves = new MutationObserver(remeasure);
	barMoves.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class"],
	});
	signal.addEventListener("abort", () => {
		unwatch();
		arrivals.disconnect();
		barMoves.disconnect();
		following?.disconnect();
		title.remove();
		row.remove();
	});
	return { title: title, row: row, entry: () => focused };
}
