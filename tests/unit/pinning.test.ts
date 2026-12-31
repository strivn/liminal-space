// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	type PostBox,
	pinnedRow,
	pinnedTitleOffset,
	pinReading,
	postInFocus,
	slidesIn,
} from "../../site/page/pinning.ts";

const BAR = 100;

// Title is 40px high
function post(key: string, top: number, height: number): PostBox {
	return {
		key: key,
		titleBottom: top + 40,
		top: top,
		bottom: top + height,
		rowTop: top + height - 60,
	};
}

describe("the post in focus", () => {
	test("the topmost post on screen is in focus before its title reaches the bar", () => {
		const posts = [post("a", 120, 500), post("b", 640, 500)];
		expect(postInFocus(posts, BAR)).toBe(0);
	});

	test("a post stays in focus until its end passes the bar, and then the next one is", () => {
		const posts = [post("a", -399, 500), post("b", 121, 500)];
		expect(postInFocus(posts, BAR)).toBe(0);
		const later = [post("a", -400, 500), post("b", 120, 500)];
		expect(postInFocus(later, BAR)).toBe(1);
	});

	test("a hidden post is never in focus", () => {
		const hidden = { key: "a", titleBottom: 0, top: 0, bottom: 0, rowTop: 0 };
		expect(postInFocus([hidden, post("b", 200, 500)], BAR)).toBe(1);
		expect(postInFocus([hidden], BAR)).toBeNull();
	});

	test("the pinned title is pushed up by its post's end", () => {
		const height = 34;
		// Only a near end pushes
		expect(pinnedTitleOffset(400, BAR, height)).toBe(0);
		expect(pinnedTitleOffset(BAR + height, BAR, height)).toBe(0);
		expect(pinnedTitleOffset(BAR + height - 10, BAR, height)).toBe(-10);
		expect(pinnedTitleOffset(BAR, BAR, height)).toBe(-height);
	});
});

describe("the pinned button row", () => {
	const SCREEN = 956;
	const ROW = 61;
	// Own row takes over here
	const SPOT = SCREEN - ROW;

	test("a long post's row pins while its own row is below the screen", () => {
		const long = post("a", 0, 3000);
		expect(pinnedRow(long, long.rowTop, SCREEN, ROW)).toBe(true);
		// Partly on screen, above spot
		expect(pinnedRow(long, SPOT + 1, SCREEN, ROW)).toBe(true);
	});

	test("the pinned row goes once the post's own row scrolls up to where the pinned row sits", () => {
		const long = post("a", 0, 3000);
		expect(pinnedRow(long, SPOT, SCREEN, ROW)).toBe(false);
		expect(pinnedRow(long, 300, SCREEN, ROW)).toBe(false);
	});

	test("the row pins once the post's title shows above it", () => {
		// Title ends 40px below top
		const showing = post("a", SPOT - 40, 3000);
		expect(pinnedRow(showing, showing.rowTop, SCREEN, ROW)).toBe(true);
		const below = post("a", SPOT - 39, 3000);
		expect(pinnedRow(below, below.rowTop, SCREEN, ROW)).toBe(false);
	});

	test("a short post pins no row", () => {
		// Title under bar, post visible
		const short = post("a", 30, 480);
		expect(pinnedRow(short, short.rowTop, SCREEN, ROW)).toBe(false);
		expect(pinnedRow(null, SCREEN + 500, SCREEN, ROW)).toBe(false);
	});

	test("a new post's row slides in", () => {
		expect(slidesIn(null, "b", SCREEN + 400, SCREEN)).toBe(true);
		expect(slidesIn("a", "b", SCREEN + 400, SCREEN)).toBe(true);
	});

	test("the pinned row appears without sliding when scrolling back up past the post's own row, or when the post stays the same", () => {
		// Scrolling up: own row leaves
		expect(slidesIn(null, "a", SPOT + 1, SCREEN)).toBe(false);
		// Staying pinned is no change
		expect(slidesIn("a", "a", SCREEN + 400, SCREEN)).toBe(false);
		expect(slidesIn("a", null, SCREEN + 400, SCREEN)).toBe(false);
	});
});

describe("the pinned title and row in the page", () => {
	let pinning: AbortController | null = null;
	afterEach(() => {
		pinning?.abort();
		pinning = null;
		vi.unstubAllGlobals();
		document.body.replaceChildren();
		document.head.replaceChildren();
	});

	// Long post; returns observer callback
	function longPost() {
		const watchers: (() => void)[] = [];
		const watched: Element[] = [];
		// Reduced motion: no sliding
		vi.stubGlobal("matchMedia", () => ({ matches: true }));
		vi.stubGlobal(
			"IntersectionObserver",
			class {
				constructor(callback: () => void) {
					watchers.push(callback);
				}
				observe(target: Element) {
					watched.push(target);
				}
				disconnect() {}
			},
		);
		document.head.innerHTML = "<style>.pinned-row { height: 61px }</style>";
		const bar = document.createElement("div");
		bar.style.top = "0px";
		const main = document.createElement("main");
		main.innerHTML = `<article class="entry" id="long">
			<h3 class="entry__title">A long <em>post</em></h3>
			<div class="entry__rail">
				<button type="button" data-depth="abstract" aria-pressed="false">Abstract</button>
				<button type="button" data-depth="paper" aria-pressed="false">Paper</button>
			</div></article>`;
		document.body.append(bar, main);
		const article = main.querySelector("article") as HTMLElement;
		const box = (top: number, bottom: number) => () =>
			({ top, bottom }) as DOMRect;
		article.getBoundingClientRect = box(-100, 3000);
		(
			article.querySelector(".entry__title") as HTMLElement
		).getBoundingClientRect = box(-150, -50);
		(
			article.querySelector(".entry__rail") as HTMLElement
		).getBoundingClientRect = box(2900, 2961);
		pinning = new AbortController();
		const { row } = pinReading({ main, bar }, pinning.signal);
		const first = watchers[0];
		if (first === undefined) throw new Error("no observer was made");
		return { row, main, article, bar, watched, cross: first };
	}

	test("the title and buttons of the post being read pin, and Tab and screen readers skip the pinned copies", () => {
		const { row, cross } = longPost();
		cross();
		const title = document.querySelector<HTMLElement>(".pinned-title");
		expect(title?.hidden).toBe(false);
		expect(title?.textContent).toBe("A long post");
		expect(row.hidden).toBe(false);
		expect(
			Array.from(
				row.querySelectorAll("button"),
				(button) => button.textContent,
			),
		).toEqual(["Abstract", "Paper"]);
		for (const button of row.querySelectorAll("button"))
			expect(button.getAttribute("tabindex")).toBe("-1");
		expect(title?.getAttribute("aria-hidden")).toBe("true");
		expect(row.getAttribute("aria-hidden")).toBe("true");
	});

	test("a post added later is watched, and the posts before it are not watched again", async () => {
		const { main, article, watched } = longPost();
		const later = document.createElement("article");
		later.className = "entry";
		watched.length = 0;
		main.append(later);
		await vi.waitFor(() => expect(watched).toContain(later));
		expect(watched).not.toContain(article);
	});

	test("a press on a pinned button is a press on the same button of the post", () => {
		const { row, article, cross } = longPost();
		cross();
		const pressed = vi.fn();
		article
			.querySelector('[data-depth="paper"]')
			?.addEventListener("click", pressed);
		(row.querySelectorAll("button")[1] as HTMLElement).click();
		expect(pressed).toHaveBeenCalledTimes(1);
	});

	test("a pinned button shows the same pressed state as the post's own button", async () => {
		const { row, article, cross } = longPost();
		cross();
		article
			.querySelector('[data-depth="abstract"]')
			?.setAttribute("aria-pressed", "true");
		await vi.waitFor(() =>
			expect(
				row
					.querySelector('[data-depth="abstract"]')
					?.getAttribute("aria-pressed"),
			).toBe("true"),
		);
	});

	test("the buttons pin while the title is still on screen, the title only once it is under the bar, and stopping removes both", () => {
		const { row, article, cross } = longPost();
		(
			article.querySelector(".entry__title") as HTMLElement
		).getBoundingClientRect = () => ({ top: 80, bottom: 120 }) as DOMRect;
		cross();
		expect(document.querySelector<HTMLElement>(".pinned-title")?.hidden).toBe(
			true,
		);
		expect(row.hidden).toBe(false);
		pinning?.abort();
		expect(document.querySelector(".pinned-title")).toBeNull();
		expect(document.querySelector(".pinned-row")).toBeNull();
	});

	const titlePlace = () =>
		document.querySelector<HTMLElement>(".pinned-title")?.style.transform;

	test("the pinned title follows the bar when the views show above it and when they go", async () => {
		const { bar, cross } = longPost();
		cross();
		expect(titlePlace()).toBe("translateY(0px)");
		bar.style.top = "44px";
		document.documentElement.classList.add("views-above");
		await vi.waitFor(() => expect(titlePlace()).toBe("translateY(44px)"));
		bar.style.top = "0px";
		document.documentElement.classList.remove("views-above");
		await vi.waitFor(() => expect(titlePlace()).toBe("translateY(0px)"));
	});

	test("the pinned title follows the bar when the screen's size changes", () => {
		const { bar, cross } = longPost();
		cross();
		bar.style.top = "44px";
		window.dispatchEvent(new Event("resize"));
		expect(titlePlace()).toBe("translateY(44px)");
	});
});
