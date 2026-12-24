// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	isReadSwipe,
	keyboardInset,
	PHONE_QUERY,
	placeLine,
	startPhoneGestures,
} from "../../site/page/phone.ts";
import { ownerEntry } from "../support/owner-entry.ts";

describe("the measures", () => {
	test.each([
		["a keyboard up", 956, 616, 0, 340],
		["a keyboard up and the viewport scrolled down", 956, 616, 120, 220],
		["a viewport taller than the window", 956, 1000, 0, 0],
	])(
		"how far the keyboard covers the page with %s",
		(_name, inner, height, offset, inset) => {
			expect(keyboardInset(inner, height, offset)).toBe(inset);
		},
	);

	test.each([
		["a clear left", -80, 10, false, true],
		["too short", -40, 0, false, false],
		["half as far up as across", -80, 40, false, false],
		["a clear left while text is selected", -80, 10, true, false],
	])(
		"a swipe marks an entry only when it goes clearly left with no text selected: %s",
		(_name, dx, dy, selected, counts) => {
			expect(isReadSwipe(dx, dy, selected)).toBe(counts);
		},
	);
});

function phonePage() {
	const main = document.createElement("main");
	main.innerHTML = `
		<article class="entry" id="paper">
			<div class="entry__body">text</div>
			<div class="entry__rail">
				<button type="button" data-depth="abstract" aria-pressed="false" aria-label="Abstract"></button>
				<button type="button" data-depth="paper" aria-pressed="false" aria-label="Paper"></button>
				<button type="button" class="rail-button" id="learn">Learn first</button>
			</div>
		</article>
		<article class="entry" id="news">
			<div class="entry__body">text</div>
			<div class="entry__rail"><button type="button" class="rail-button">Copy</button></div>
		</article>`;
	const bar = document.createElement("div");
	const contents = document.createElement("details");
	const sheet = document.createElement("dialog");
	const sheetHandle = document.createElement("div");
	sheet.append(sheetHandle);
	document.body.append(bar, main, contents, sheet);
	const dismissSheet = vi.fn();
	return { main, bar, contents, sheet, sheetHandle, dismissSheet };
}
type PhonePage = ReturnType<typeof phonePage>;

function touch(target: Element, type: string, x: number, y: number) {
	const event = new PointerEvent(type, {
		pointerType: "touch",
		pointerId: 1,
		clientX: x,
		clientY: y,
		bubbles: true,
		cancelable: true,
	});
	target.dispatchEvent(event);
	return event;
}

let isPhone = true;
let reducedMotion = false;
const phoneListeners: (() => void)[] = [];

type Spring = {
	element: Element;
	keyframes: Keyframe[];
	cancel: () => void;
	land: () => void;
};
let springs: Spring[] = [];
function springOf(element: Element): Spring | undefined {
	return springs.find((spring) => spring.element === element);
}
function becomePhone(next: boolean) {
	isPhone = next;
	for (const listener of phoneListeners) listener();
}

beforeEach(() => {
	isPhone = true;
	reducedMotion = false;
	phoneListeners.length = 0;
	springs = [];
	vi.stubGlobal("matchMedia", (query: string) => ({
		get matches() {
			if (query === "(prefers-reduced-motion: reduce)") return reducedMotion;
			return isPhone && query === PHONE_QUERY;
		},
		media: query,
		addEventListener: (_type: string, listener: () => void) => {
			if (query === PHONE_QUERY) phoneListeners.push(listener);
		},
		removeEventListener: () => {},
	}));
	// jsdom lacks observers, pointer capture
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
	Element.prototype.setPointerCapture = () => {};
	Element.prototype.animate = function (keyframes) {
		let land = () => {};
		const finished = new Promise<void>((resolve) => {
			land = resolve;
		});
		const spring = {
			element: this,
			keyframes: keyframes as Keyframe[],
			cancel: vi.fn(),
			land: land,
		};
		springs.push(spring);
		return { ...spring, finished: finished } as unknown as Animation;
	};
});

afterEach(() => {
	becomePhone(false);
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.replaceChildren();
	document.getSelection()?.removeAllRanges();
});

function start(page: PhonePage) {
	startPhoneGestures(page);
}

// Pins the paper as being read
function pinPaper(page: PhonePage): HTMLElement {
	const entry = page.main.querySelector("#paper") as HTMLElement;
	entry.getBoundingClientRect = () =>
		({
			top: -100,
			bottom: 3000,
			left: 16,
			right: 424,
			height: 3100,
		}) as DOMRect;
	page.bar.style.top = "0px";
	window.dispatchEvent(new Event("resize"));
	return entry;
}

function pinnedCopy(selector: string): HTMLElement {
	const copy = document.querySelector<HTMLElement>(selector);
	if (copy === null) throw new Error(`no ${selector}`);
	return copy;
}

async function landSprings() {
	for (const spring of springs) spring.land();
	await Promise.resolve();
	await Promise.resolve();
}

describe("holding a rail button", () => {
	test("holding a rail button for 500 ms shows its name until the finger lifts, and the click after the hold is dropped", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const button = page.main.querySelector("#learn") as HTMLElement;
		const pressed = vi.fn();
		button.addEventListener("click", pressed);

		touch(button, "pointerdown", 10, 10);
		vi.advanceTimersByTime(499);
		expect(button.classList.contains("rail-button--held")).toBe(false);
		vi.advanceTimersByTime(1);
		expect(button.classList.contains("rail-button--held")).toBe(true);

		touch(button, "pointerup", 10, 10);
		expect(button.classList.contains("rail-button--held")).toBe(false);
		button.click();
		expect(pressed).not.toHaveBeenCalled();
	});

	test("a tap shorter than 500 ms shows no name and its click goes through", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const button = page.main.querySelector("#learn") as HTMLElement;
		const pressed = vi.fn();
		button.addEventListener("click", pressed);

		touch(button, "pointerdown", 10, 10);
		vi.advanceTimersByTime(300);
		touch(button, "pointerup", 10, 10);
		vi.advanceTimersByTime(1000);
		expect(button.classList.contains("rail-button--held")).toBe(false);
		button.click();
		expect(pressed).toHaveBeenCalledTimes(1);
	});

	test("a click that comes long after a hold is a new tap and goes through", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const button = page.main.querySelector("#learn") as HTMLElement;
		const pressed = vi.fn();
		button.addEventListener("click", pressed);
		touch(button, "pointerdown", 10, 10);
		vi.advanceTimersByTime(500);
		touch(button, "pointerup", 10, 10);
		vi.advanceTimersByTime(700);
		button.click();
		expect(pressed).toHaveBeenCalledTimes(1);
	});

	test("the browser's own menu never opens on a rail button", () => {
		const page = phonePage();
		start(page);
		const menu = new MouseEvent("contextmenu", {
			bubbles: true,
			cancelable: true,
		});
		page.main.querySelector("#learn")?.dispatchEvent(menu);
		expect(menu.defaultPrevented).toBe(true);
		const elsewhere = new MouseEvent("contextmenu", {
			bubbles: true,
			cancelable: true,
		});
		page.main.querySelector(".entry__body")?.dispatchEvent(elsewhere);
		expect(elsewhere.defaultPrevented).toBe(false);
	});
});

describe("swiping an entry left", () => {
	const toggles = (page: PhonePage) => {
		const abstract = vi.fn();
		const paper = vi.fn();
		page.main
			.querySelector('[data-depth="abstract"]')
			?.addEventListener("click", abstract);
		page.main
			.querySelector('[data-depth="paper"]')
			?.addEventListener("click", paper);
		return { abstract, paper };
	};
	const swipe = (target: Element, dx: number, dy: number) => {
		touch(target, "pointerdown", 300, 100);
		touch(target, "pointermove", 300 + dx, 100 + dy);
		touch(target, "pointerup", 300 + dx, 100 + dy);
	};

	test("swiping an unread paper left presses its Abstract button, as a tap would", () => {
		const page = phonePage();
		start(page);
		const clicks = toggles(page);
		swipe(page.main.querySelector("#paper .entry__body") as Element, -120, 10);
		expect(clicks.abstract).toHaveBeenCalledTimes(1);
		expect(clicks.paper).not.toHaveBeenCalled();
	});

	test("swiping a read paper left presses the button it is marked with, which marks it unread", () => {
		const page = phonePage();
		start(page);
		page.main
			.querySelector('[data-depth="paper"]')
			?.setAttribute("aria-pressed", "true");
		const clicks = toggles(page);
		swipe(page.main.querySelector("#paper .entry__body") as Element, -120, 10);
		expect(clicks.paper).toHaveBeenCalledTimes(1);
		expect(clicks.abstract).not.toHaveBeenCalled();
	});

	test("during a swipe the entry follows the finger with the button's name behind it, and letting go puts it back", async () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const entry = page.main.querySelector("#paper") as HTMLElement;
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 220, 104);
		vi.advanceTimersToNextFrame();
		expect(entry.classList.contains("entry--swiping")).toBe(true);
		expect(entry.style.translate).toBe("-80px");
		expect(entry.nextElementSibling?.textContent).toBe("Abstract");
		touch(body, "pointerup", 220, 104);
		await landSprings();
		expect(entry.classList.contains("entry--swiping")).toBe(false);
		expect(entry.style.translate).toBe("");
		expect(page.main.querySelector(".entry__swipe")).toBeNull();
	});

	test("the entry moves to the finger's latest position once per frame, however many moves the frame holds", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const entry = page.main.querySelector("#paper") as HTMLElement;
		const body = entry.querySelector(".entry__body") as Element;
		const frame = vi.spyOn(window, "requestAnimationFrame");
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 280, 100);
		touch(body, "pointermove", 250, 100);
		touch(body, "pointermove", 210, 100);
		expect(frame).toHaveBeenCalledTimes(1);
		expect(entry.style.translate).toBe("");
		vi.advanceTimersToNextFrame();
		expect(entry.style.translate).toBe("-90px");
		touch(body, "pointermove", 200, 100);
		expect(frame).toHaveBeenCalledTimes(2);
	});

	test("the pinned title and the pinned row slide with the entry they belong to", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const entry = pinPaper(page);
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 180, 100);
		vi.advanceTimersToNextFrame();
		expect(pinnedCopy(".pinned-title").style.translate).toBe("-120px");
		expect(pinnedCopy(".pinned-row").style.translate).toBe("-120px");
	});

	test("the pinned title and the pinned row stay put while a different entry is swiped", () => {
		vi.useFakeTimers();
		const page = phonePage();
		page.main.insertAdjacentHTML(
			"beforeend",
			`<article class="entry" id="other">
				<div class="entry__body">text</div>
				<div class="entry__rail"><button type="button" data-depth="abstract" aria-pressed="false" aria-label="Abstract"></button></div>
			</article>`,
		);
		start(page);
		pinPaper(page);
		const other = page.main.querySelector("#other") as HTMLElement;
		const body = other.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 180, 100);
		vi.advanceTimersToNextFrame();
		expect(other.style.translate).toBe("-120px");
		expect(pinnedCopy(".pinned-title").style.translate).toBe("");
		expect(pinnedCopy(".pinned-row").style.translate).toBe("");
	});

	test("the name behind the entry stays at the height the finger started", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const entry = page.main.querySelector("#paper") as HTMLElement;
		entry.getBoundingClientRect = () =>
			({ top: 40, bottom: 640, left: 16, right: 424, height: 600 }) as DOMRect;
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 340);
		touch(body, "pointermove", 220, 360);
		const label = page.main.querySelector<HTMLElement>(".entry__swipe-label");
		expect(label?.style.top).toBe("288px");
		touch(body, "pointermove", 150, 400);
		vi.advanceTimersToNextFrame();
		expect(label?.style.top).toBe("288px");
	});

	test("the panel behind the entry covers the whole entry from the start and keeps its size for the whole swipe", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const entry = page.main.querySelector("#paper") as HTMLElement;
		entry.getBoundingClientRect = () =>
			({ top: 40, bottom: 640, left: 16, right: 424, height: 600 }) as DOMRect;
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 340);
		touch(body, "pointermove", 280, 340);
		vi.advanceTimersToNextFrame();
		const panel = entry.nextElementSibling as HTMLElement;
		const size = panel.getAttribute("style");
		expect(panel.style.top).toBe("40px");
		expect(panel.style.height).toBe("600px");
		expect(panel.style.width).toBe(`${window.innerWidth}px`);
		touch(body, "pointermove", 100, 360);
		vi.advanceTimersToNextFrame();
		expect(panel.getAttribute("style")).toBe(size);
	});

	test("the name behind the entry rides the entry's moving edge until it reaches its place, then stays there", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		vi.stubGlobal("innerWidth", 440);
		const measured = HTMLElement.prototype.getBoundingClientRect;
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
			function (this: HTMLElement) {
				if (this.classList.contains("entry__swipe-label"))
					return { left: 314, right: 416 } as DOMRect;
				return measured.call(this);
			},
		);
		const body = page.main.querySelector("#paper .entry__body") as Element;
		touch(body, "pointerdown", 400, 100);
		const shiftAt = (x: number) => {
			touch(body, "pointermove", x, 100);
			vi.advanceTimersToNextFrame();
			return page.main.querySelector<HTMLElement>(".entry__swipe-label")?.style
				.translate;
		};
		expect(shiftAt(340)).toBe("78px");
		expect(shiftAt(300)).toBe("38px");
		expect(shiftAt(262)).toBe("0px");
		expect(shiftAt(200)).toBe("0px");
	});

	test("letting go springs the entry, its pinned title and its pinned row back together, and the panel goes once they are back", async () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const entry = pinPaper(page);
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 200, 100);
		vi.advanceTimersToNextFrame();
		touch(body, "pointerup", 200, 100);
		for (const element of [
			entry,
			pinnedCopy(".pinned-title"),
			pinnedCopy(".pinned-row"),
		])
			expect(springOf(element)?.keyframes).toEqual([
				{ translate: "-100px 0" },
				{ translate: "0 0" },
			]);
		expect(page.main.querySelector(".entry__swipe")).not.toBeNull();
		await landSprings();
		expect(page.main.querySelector(".entry__swipe")).toBeNull();
		expect(entry.classList.contains("entry--swiping")).toBe(false);
	});

	test("with reduced motion, letting go puts the entry back at once", () => {
		vi.useFakeTimers();
		reducedMotion = true;
		const page = phonePage();
		start(page);
		const entry = page.main.querySelector("#paper") as HTMLElement;
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 200, 100);
		vi.advanceTimersToNextFrame();
		touch(body, "pointerup", 200, 100);
		expect(springs).toHaveLength(0);
		expect(entry.style.translate).toBe("");
		expect(page.main.querySelector(".entry__swipe")).toBeNull();
	});

	test("a new touch while the entry springs back puts it back at once and starts a new swipe", () => {
		vi.useFakeTimers();
		const page = phonePage();
		start(page);
		const entry = page.main.querySelector("#paper") as HTMLElement;
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 200, 100);
		vi.advanceTimersToNextFrame();
		touch(body, "pointerup", 200, 100);
		const spring = springOf(entry);
		touch(body, "pointerdown", 300, 100);
		expect(spring?.cancel).toHaveBeenCalled();
		expect(page.main.querySelector(".entry__swipe")).toBeNull();
		touch(body, "pointermove", 250, 100);
		vi.advanceTimersToNextFrame();
		expect(entry.style.translate).toBe("-50px");
		expect(page.main.querySelectorAll(".entry__swipe")).toHaveLength(1);
	});

	test("the name behind a read paper being swiped says Unread", () => {
		const page = phonePage();
		start(page);
		page.main
			.querySelector('[data-depth="abstract"]')
			?.setAttribute("aria-pressed", "true");
		const body = page.main.querySelector("#paper .entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 200, 100);
		expect(page.main.querySelector("#paper + .entry__swipe")?.textContent).toBe(
			"Unread",
		);
	});

	test.each([
		["a swipe on a news item", "#news", -120, 0],
		["a swipe right", "#paper", 120, 0],
		["a swipe that is mostly vertical", "#paper", -80, 120],
		["a swipe that is too short", "#paper", -40, 0],
	])("%s marks nothing", async (_name, entry, dx, dy) => {
		const page = phonePage();
		start(page);
		const clicks = toggles(page);
		swipe(page.main.querySelector(`${entry} .entry__body`) as Element, dx, dy);
		expect(clicks.abstract).not.toHaveBeenCalled();
		expect(clicks.paper).not.toHaveBeenCalled();
		await landSprings();
		expect(page.main.querySelector(".entry--swiping")).toBeNull();
	});

	test("with text selected, a swipe left marks nothing", () => {
		const page = phonePage();
		start(page);
		const clicks = toggles(page);
		const body = page.main.querySelector("#paper .entry__body") as Element;
		const range = document.createRange();
		range.selectNodeContents(body);
		document.getSelection()?.addRange(range);
		swipe(body, -120, 0);
		expect(clicks.abstract).not.toHaveBeenCalled();
	});

	test("dragging with a mouse marks nothing", () => {
		const page = phonePage();
		start(page);
		const clicks = toggles(page);
		const body = page.main.querySelector("#paper .entry__body") as Element;
		for (const [type, x] of [
			["pointerdown", 300],
			["pointermove", 180],
			["pointerup", 180],
		] as const) {
			body.dispatchEvent(
				new PointerEvent(type, {
					pointerType: "mouse",
					pointerId: 1,
					clientX: x,
					clientY: 100,
					bubbles: true,
				}),
			);
		}
		expect(clicks.abstract).not.toHaveBeenCalled();
	});

	test("leaving the phone layout mid-swipe puts the entry back", () => {
		const page = phonePage();
		start(page);
		const entry = page.main.querySelector("#paper") as HTMLElement;
		const body = entry.querySelector(".entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 180, 100);
		expect(entry.classList.contains("entry--swiping")).toBe(true);
		becomePhone(false);
		expect(entry.classList.contains("entry--swiping")).toBe(false);
		expect(entry.style.translate).toBe("");
		expect(page.main.querySelector(".entry__swipe")).toBeNull();
	});
});

describe("closing the sheet and the contents by dragging", () => {
	test("the sheet follows a downward drag, springs back short of 100 px, and closes past 100 px", () => {
		const page = phonePage();
		start(page);
		touch(page.sheetHandle, "pointerdown", 100, 100);
		touch(page.sheetHandle, "pointermove", 100, 160);
		expect(page.sheet.style.translate).toBe("0px 60px");
		touch(page.sheetHandle, "pointerup", 100, 160);
		expect(page.sheet.style.translate).toBe("");
		expect(page.dismissSheet).not.toHaveBeenCalled();

		touch(page.sheetHandle, "pointerdown", 100, 100);
		touch(page.sheetHandle, "pointermove", 100, 240);
		touch(page.sheetHandle, "pointerup", 100, 240);
		expect(page.dismissSheet).toHaveBeenCalledTimes(1);
	});

	test("the sheet does not follow a finger moving up", () => {
		const page = phonePage();
		start(page);
		touch(page.sheetHandle, "pointerdown", 100, 300);
		touch(page.sheetHandle, "pointermove", 100, 100);
		expect(page.sheet.style.translate).toBe("0px");
		touch(page.sheetHandle, "pointerup", 100, 100);
		expect(page.dismissSheet).not.toHaveBeenCalled();
	});

	test("the unfolded contents close when their grip is dragged up past 100 px, and stay open short of it", () => {
		const page = phonePage();
		start(page);
		page.contents.open = true;
		const grip = page.contents.querySelector(".contents__grip") as HTMLElement;
		touch(grip, "pointerdown", 100, 500);
		touch(grip, "pointermove", 100, 440);
		touch(grip, "pointerup", 100, 440);
		expect(page.contents.open).toBe(true);
		touch(grip, "pointerdown", 100, 500);
		touch(grip, "pointermove", 100, 360);
		touch(grip, "pointerup", 100, 360);
		expect(page.contents.open).toBe(false);
	});
});

describe("a paper's title", () => {
	function tappedTitle(page: PhonePage) {
		const title = document.createElement("h3");
		title.className = "entry__title";
		const link = document.createElement("a");
		link.href = "https://example.org/paper.pdf";
		title.append(link);
		page.main.append(title);
		document.addEventListener("click", (event) => event.preventDefault(), {
			once: true,
		});
		link.click();
		return link;
	}

	test("on a phone, a title in Selected opens in a new tab over the page too", () => {
		const page = phonePage();
		start(page);
		const title = document.createElement("h3");
		title.className = "standout__title";
		const link = document.createElement("a");
		link.href = "https://example.org/paper.pdf";
		title.append(link);
		document.body.append(title);
		document.addEventListener("click", (event) => event.preventDefault(), {
			once: true,
		});
		link.click();
		expect(link.target).toBe("_blank");
		expect(link.rel).toBe("noopener");
	});

	test("on a phone, a paper's title opens in a new tab over the page, and on a desktop window in the same tab", () => {
		const page = phonePage();
		start(page);
		const onPhone = tappedTitle(page);
		expect(onPhone.target).toBe("_blank");
		expect(onPhone.rel).toBe("noopener");
		becomePhone(false);
		const onDesktop = tappedTitle(page);
		expect(onDesktop.target).toBe("");
	});
});

describe("the gestures switch on and off with the phone layout", () => {
	test("on a desktop window nothing is attached: no grip, no hold, no swipe", () => {
		vi.useFakeTimers();
		isPhone = false;
		const page = phonePage();
		start(page);
		expect(page.contents.querySelector(".contents__grip")).toBeNull();
		const button = page.main.querySelector("#learn") as HTMLElement;
		touch(button, "pointerdown", 10, 10);
		vi.advanceTimersByTime(600);
		expect(button.classList.contains("rail-button--held")).toBe(false);
		const abstract = vi.fn();
		page.main
			.querySelector('[data-depth="abstract"]')
			?.addEventListener("click", abstract);
		const body = page.main.querySelector("#paper .entry__body") as Element;
		touch(body, "pointerdown", 300, 100);
		touch(body, "pointermove", 180, 100);
		touch(body, "pointerup", 180, 100);
		expect(abstract).not.toHaveBeenCalled();
	});

	test("switching to the phone layout turns the gestures on once, and switching back turns them off", () => {
		vi.useFakeTimers();
		isPhone = false;
		const page = phonePage();
		start(page);
		becomePhone(true);
		expect(page.contents.querySelectorAll(".contents__grip")).toHaveLength(1);
		const button = page.main.querySelector("#learn") as HTMLElement;
		touch(button, "pointerdown", 10, 10);
		vi.advanceTimersByTime(500);
		expect(button.classList.contains("rail-button--held")).toBe(true);
		touch(button, "pointerup", 10, 10);

		becomePhone(false);
		expect(page.contents.querySelector(".contents__grip")).toBeNull();
		touch(button, "pointerdown", 10, 10);
		vi.advanceTimersByTime(600);
		expect(button.classList.contains("rail-button--held")).toBe(false);

		// Attached once, not twice
		becomePhone(true);
		becomePhone(true);
		expect(page.contents.querySelectorAll(".contents__grip")).toHaveLength(1);
	});

	test("the strip's ring marks the day being read as the page scrolls, and goes when the layout stops being a phone", () => {
		const watchers: {
			observed: Element[];
			callback: IntersectionObserverCallback;
			disconnected: boolean;
		}[] = [];
		vi.stubGlobal(
			"IntersectionObserver",
			class {
				observed: Element[] = [];
				callback: IntersectionObserverCallback;
				disconnected = false;
				constructor(callback: IntersectionObserverCallback) {
					this.callback = callback;
					watchers.push(this);
				}
				observe(target: Element) {
					this.observed.push(target);
				}
				disconnect() {
					this.disconnected = true;
				}
			},
		);
		Element.prototype.checkVisibility = () => true;
		const page = phonePage();
		page.main.innerHTML = ["2026-09-27", "2026-09-24", "2026-09-23"]
			.map((date) => `<section class="day" data-date="${date}"></section>`)
			.join("");
		page.bar.innerHTML = `<div class="phone-bar__strip">${[
			"2026-09-23",
			"2026-09-24",
			"2026-09-27",
		]
			.map(
				(date) => `<button class="heatmap__day" data-date="${date}"></button>`,
			)
			.join("")}</div>`;
		start(page);
		const dayWatcher = watchers.find((one) =>
			one.observed.some((node) => node.classList.contains("day")),
		);
		if (dayWatcher === undefined)
			throw new Error("no observer watches the days");
		expect(dayWatcher.observed).toHaveLength(3);
		const ringed = () =>
			Array.from(
				page.bar.querySelectorAll(".heatmap__day[aria-current]"),
				(square) => (square as HTMLElement).dataset.date,
			);
		const reaches = (...dates: string[]) =>
			dayWatcher.callback(
				dayWatcher.observed.map(
					(target) =>
						({
							target,
							isIntersecting: dates.includes(
								(target as HTMLElement).dataset.date || "",
							),
						}) as IntersectionObserverEntry,
				),
				dayWatcher as unknown as IntersectionObserver,
			);

		reaches("2026-09-27", "2026-09-24");
		expect(ringed()).toEqual(["2026-09-24"]);
		reaches("2026-09-27");
		expect(ringed()).toEqual(["2026-09-27"]);
		// At top, first day rings
		reaches();
		expect(ringed()).toEqual(["2026-09-27"]);

		becomePhone(false);
		expect(dayWatcher.disconnected).toBe(true);
		expect(ringed()).toEqual([]);
	});
});

test("a status notice sits above a phone's pinned action row in the stylesheet", () => {
	const readStyle = (file: string) =>
		readFileSync(resolve(process.cwd(), "site/style", file), "utf8").replace(
			/\/\*[\s\S]*?\*\//g,
			"",
		);
	const tokens = new Map<string, number>();
	for (const match of readStyle("tokens.css").matchAll(
		/(--z-[a-z-]+)\s*:\s*(-?\d+)\s*;/g,
	)) {
		if (match[1] !== undefined) tokens.set(match[1], Number(match[2]));
	}
	const zOf = (css: string, selector: string) => {
		const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const block = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1];
		const token = block?.match(/z-index\s*:\s*var\((--z-[a-z-]+)\)/)?.[1];
		return token === undefined ? undefined : tokens.get(token);
	};
	const noticeZ = zOf(readStyle("notice.css"), ".notice");
	const pinnedRowZ = zOf(readStyle("phone.css"), ".pinned-row");
	expect(noticeZ).toBeDefined();
	expect(pinnedRowZ).toBeDefined();
	expect(noticeZ).toBeGreaterThan(pinnedRowZ as number);
});

describe("the views above the bar", () => {
	// The page moves with no finger on it
	function moveTo(y: number) {
		vi.stubGlobal("scrollY", y);
		window.dispatchEvent(new Event("scroll"));
	}
	// A reader's finger moving the page
	function scrollTo(y: number) {
		window.dispatchEvent(new Event("touchmove"));
		moveTo(y);
	}
	beforeEach(() => {
		Object.defineProperty(document.documentElement, "scrollHeight", {
			value: 5000,
			configurable: true,
		});
	});
	afterEach(() => {
		Reflect.deleteProperty(document.documentElement, "scrollHeight");
	});
	const viewsShow = () =>
		document.documentElement.classList.contains("views-above");
	const settle = () => new Promise((done) => setTimeout(done));

	test("on a phone, the views show above the bar with the last 7 days when the page scrolls up, and hide when it scrolls down", () => {
		start(phonePage());
		scrollTo(400);
		expect(viewsShow()).toBe(false);
		scrollTo(390);
		expect(viewsShow()).toBe(false);
		scrollTo(380);
		expect(viewsShow()).toBe(true);
		scrollTo(420);
		expect(viewsShow()).toBe(false);
	});

	test("the views stay hidden above the bar while the comment sheet or Contents is open", async () => {
		const page = phonePage();
		start(page);
		scrollTo(400);
		scrollTo(300);
		expect(viewsShow()).toBe(true);

		page.contents.open = true;
		await settle();
		expect(viewsShow()).toBe(false);
		page.contents.open = false;
		await settle();
		expect(viewsShow()).toBe(true);

		page.sheet.setAttribute("open", "");
		await settle();
		expect(viewsShow()).toBe(false);
	});

	test("a scroll the page makes itself, or the bounce past the end of the page, leaves the views hidden", () => {
		start(phonePage());
		moveTo(900);
		moveTo(300);
		expect(viewsShow()).toBe(false);

		const end = 5000 - window.innerHeight;
		scrollTo(end);
		moveTo(end + 70);
		moveTo(end);
		expect(viewsShow()).toBe(false);
	});

	test("a window with a mouse never shows the views above the bar", () => {
		becomePhone(false);
		start(phonePage());
		scrollTo(400);
		scrollTo(300);
		expect(viewsShow()).toBe(false);
	});

	test("a place saved while the views show above the bar comes back at the same height in the window", () => {
		const bar = document.createElement("div");
		const views = document.createElement("nav");
		Object.defineProperty(bar, "offsetHeight", { value: 56 });
		Object.defineProperty(views, "offsetHeight", { value: 44 });
		document.body.append(views, bar);
		bar.style.top = "59px";
		const hidden = placeLine(bar, views);
		document.documentElement.classList.add("views-above");
		bar.style.top = "103px";
		const shown = placeLine(bar, views);
		document.documentElement.classList.remove("views-above");
		expect(hidden).toBe(115);
		expect(shown).toBe(hidden);
	});
});

// Each item of the row with the orders phone.css gives it
function phoneRow(article: Element) {
	const css = readFileSync(
		resolve(process.cwd(), "site/style/phone.css"),
		"utf8",
	).replace(/\/\*[\s\S]*?\*\//g, "");
	const rules = [...css.matchAll(/([^{}]+)\{\s*order:\s*(-?\d+);\s*\}/g)].map(
		(rule) => ({ selector: (rule[1] ?? "").trim(), order: Number(rule[2]) }),
	);
	return [...article.querySelectorAll(".entry__rail-col > *")].map((item) => ({
		orders: rules
			.filter((rule) => item.matches(rule.selector))
			.map((rule) => rule.order),
		names: [item, ...item.querySelectorAll("*")]
			.filter((node) => node.matches("button[aria-label], a[aria-label]"))
			.map((node) => node.getAttribute("aria-label")),
	}));
}

// Button names in the order the row lays them out
function phoneRowNames(row: ReturnType<typeof phoneRow>) {
	return row
		.map((item, index) => ({ item, index }))
		.sort(
			(a, b) =>
				(a.item.orders[0] ?? 0) - (b.item.orders[0] ?? 0) || a.index - b.index,
		)
		.flatMap(({ item }) => item.names);
}

describe("an entry's row of buttons", () => {
	test("an entry's row of buttons holds the read buttons first, and a news item without them starts with Comment", () => {
		const paper = ownerEntry({
			id: "arxiv:2601.00001",
			type: "paper",
			title: "A paper",
		});
		const paperRow = phoneRow(paper);
		// One rule orders each item, so no rule's place in the file decides
		for (const item of paperRow) expect(item.orders).toHaveLength(1);
		expect(phoneRowNames(paperRow).slice(0, 3)).toEqual([
			"Abstract",
			"Paper",
			"Comment",
		]);
		const news = ownerEntry({
			id: "news:x",
			type: "news",
			title: "A news item",
		});
		const newsRow = phoneRow(news);
		for (const item of newsRow) expect(item.orders).toHaveLength(1);
		expect(phoneRowNames(newsRow)[0]).toBe("Comment");
	});
});
