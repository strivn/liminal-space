// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import {
	hashIds,
	hashTarget,
	renderContents,
	startReloadAtTop,
} from "../../site/page/contents.ts";
import { itemCount, shortDayLabel } from "../../site/page/days.ts";
import type { Entry } from "../../site/page/types.ts";
import {
	holdFrames,
	loadKatex,
	monthFilesOnly,
	newsEntry,
	openPage,
	ownerState,
	paperEntry,
	pickInSearch,
	settle,
	siteOf,
	texts,
	usePage,
} from "../support/page-site.ts";

usePage();

const TODAY = "2026-09-27";
const SATURDAY = "2026-09-26";
const THURSDAY = "2026-09-24";

const papers = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, i) =>
		paperEntry(
			`${prefix}.${String(i + 1).padStart(5, "0")}`,
			`${prefix} paper ${i + 1}`,
		),
	);

function eightThreeTwo() {
	return siteOf([
		{ date: TODAY, entries: papers("2609", 8) },
		{ date: SATURDAY, entries: papers("2610", 3) },
		{ date: THURSDAY, entries: papers("2611", 2) },
	]);
}

const contentsLink = (title: string) => {
	const link = [
		...document.querySelectorAll<HTMLAnchorElement>(".contents a"),
	].find((one) => one.textContent === title);
	if (link === undefined) throw new Error(`no contents title ${title}`);
	return link;
};
const dayRow = (label: string) => {
	const row = [
		...document.querySelectorAll<HTMLButtonElement>(".contents__day"),
	].find((one) => one.textContent === label);
	if (row === undefined) throw new Error(`no contents row ${label}`);
	return row;
};
const marked = () => texts('.contents a[aria-current="true"]');
const collapseAll = () => {
	const button = document.querySelector<HTMLElement>(".contents__collapse");
	if (button === null) throw new Error("no Collapse all");
	return button;
};
const pageDay = (date: string) => {
	const day = document.querySelector<HTMLDetailsElement>(
		`details[data-date="${date}"]`,
	);
	if (day === null) throw new Error(`no day ${date}`);
	return day;
};

// Wait for the hashchange
async function goTo(title: string) {
	const link = contentsLink(title);
	let changed: Promise<unknown> | null = null;
	if (location.hash !== link.getAttribute("href"))
		changed = new Promise((done) => {
			window.addEventListener("hashchange", done, { once: true });
		});
	link.click();
	await changed;
	await settle();
}

function press(
	key: string,
	init: KeyboardEventInit = {},
	on: Element = document.body,
) {
	const event = new KeyboardEvent("keydown", {
		key: key,
		bubbles: true,
		cancelable: true,
		...init,
	});
	on.dispatchEvent(event);
	return event;
}

test("the contents show today's date and titles under their groups, and each older day as a row with its item count", async () => {
	const site = siteOf([
		{
			date: TODAY,
			entries: [
				newsEntry("tc", "Techcrunch news", { url: "https://techcrunch.com/a" }),
				paperEntry("2609.00001", "First paper"),
				{
					id: "url:lw",
					type: "article",
					title: "LessWrong post",
					url: "https://www.lesswrong.com/p",
				},
				paperEntry("2609.00002", "Second paper"),
				{
					id: "url:an",
					type: "article",
					title: "Anthropic post",
					url: "https://www.anthropic.com/p",
				},
			],
		},
		{ date: SATURDAY, entries: papers("2610", 3) },
		{ date: THURSDAY, entries: papers("2611", 2) },
	]);
	await openPage(site, { hash: "#papers" });
	expect(texts(".contents__date")).toEqual(["Sunday 27 September"]);
	expect(texts(".contents__newest .contents__group")).toEqual([
		"Papers",
		"From the labs",
		"LessWrong",
		"News",
	]);
	expect(texts(".contents__newest .contents__section li")).toEqual([
		"First paper",
		"Second paper",
		"Anthropic post",
		"LessWrong post",
		"Techcrunch news",
	]);
	expect(texts(".contents__day")).toEqual([
		"Sat 26 Sep · 3 items",
		"Thu 24 Sep · 2 items",
	]);
	expect(texts(".contents__count")).toEqual(["· 2 items"]);
});

test("a day's row and Contents count only the entries of the shown view, and follow the view", async () => {
	const mixed = (prefix: string, paperCount: number, newsCount: number) => [
		...papers(prefix, paperCount),
		...Array.from({ length: newsCount }, (_, i) =>
			newsEntry(`${prefix}-${i}`, `${prefix} news ${i + 1}`),
		),
	];
	const july = "2026-07-10";
	// Listed, then skipped on load
	const untitled = { id: "news:bad", type: "news" } as Entry;
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const site = siteOf([
		{ date: TODAY, entries: mixed("2609", 2, 1) },
		{ date: SATURDAY, entries: mixed("2610", 3, 1) },
		{ date: THURSDAY, entries: mixed("2611", 1, 2) },
		{ date: july, entries: [...mixed("2607", 1, 3), untitled] },
	]);
	const rows = () => texts(".contents__day");
	const headings = () => texts("details.day > summary");
	await openPage(site, { hash: "#papers" });
	expect(texts(".contents__count")).toEqual(["· 2 items"]);
	expect(rows()).toEqual([
		"Sat 26 Sep · 3 items",
		"Thu 24 Sep · 1 item",
		"Fri 10 Jul · 1 item",
	]);
	expect(headings()).toEqual([
		"Saturday 26 September · 3 items",
		"Thursday 24 September · 1 item",
		"Friday 10 July · 1 item",
	]);

	location.hash = "#news";
	await settle();
	expect(texts(".contents__count")).toEqual(["· 1 item"]);
	expect(rows()).toEqual([
		"Sat 26 Sep · 1 item",
		"Thu 24 Sep · 2 items",
		"Fri 10 Jul · 4 items",
	]);

	// The month file arrives
	expect(headings()[2]).toBe("Friday 10 July · 4 items");
	pageDay(july).open = true;
	await vi.waitFor(() =>
		expect(pageDay(july).querySelector("article")).not.toBeNull(),
	);
	expect(rows()[2]).toBe("Fri 10 Jul · 3 items");
	expect(headings()[2]).toBe("Friday 10 July · 3 items");
});

test('in the contents, the surprise paper is tagged "Surprise", an ad hoc paper shows an icon labelled "Ad hoc", and other papers have no tag', async () => {
	const entries = [
		paperEntry("2609.00001", "Plain"),
		paperEntry("2609.00002", "Odd one", { pick: "surprise" }),
		paperEntry("2609.00003", "Added by hand", { ad_hoc: true }),
	];
	await openPage(siteOf([{ date: TODAY, entries: entries }]));
	const item = (title: string) => contentsLink(title).closest("li");
	expect(texts(".contents__tag")).toEqual(["", "Surprise"]);
	expect(item("Odd one")?.querySelector(".contents__tag")?.textContent).toBe(
		"Surprise",
	);
	expect(item("Plain")?.querySelector(".contents__tag")).toBeNull();
	const icon = item("Added by hand")?.querySelector(".contents__tag--icon");
	expect(icon?.getAttribute("aria-label")).toBe("Ad hoc");
	expect(icon?.getAttribute("title")).toBe("Ad hoc");
	expect(icon?.textContent).toBe("");
	expect(icon?.querySelector("svg")).not.toBeNull();
});

test("in the contents, a paper title shows typeset math, and a TeX link in a title shows as plain words inside the title's link", async () => {
	loadKatex();
	await openPage(
		siteOf([
			{
				date: TODAY,
				entries: [
					paperEntry("2609.00001", "Sorting in $O(n^2)$ time"),
					paperEntry(
						"2609.00002",
						"The \\href{https://example.com/d}{Data} paper",
					),
				],
			},
		]),
	);
	expect(contentsLink("The Data paper").querySelector("a")).toBeNull();
	expect(contentsLink("The Data paper").getAttribute("href")).toBe(
		"#arxiv:2609.00002",
	);
	const first = document.querySelector('.contents a[href="#arxiv:2609.00001"]');
	expect(first?.querySelector(".katex")).not.toBeNull();
});

test("clicking an older day's row in the contents unfolds it and lists its titles, and clicking again folds it", async () => {
	await openPage(eightThreeTwo());
	const row = dayRow("Sat 26 Sep · 3 items");
	const titles = row.nextElementSibling as HTMLElement;
	expect(row.getAttribute("aria-expanded")).toBe("false");
	expect(titles.hidden).toBe(true);
	row.click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(true);
	expect(row.getAttribute("aria-expanded")).toBe("true");
	expect(titles.hidden).toBe(false);
	expect(texts(".contents__day-titles:not([hidden]) li")).toEqual([
		"2610 paper 1",
		"2610 paper 2",
		"2610 paper 3",
	]);
	row.click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(false);
	expect(titles.hidden).toBe(true);
});

test("folding a day in the page also folds it in the contents, and unfolding it in the page unfolds it there", async () => {
	await openPage(eightThreeTwo());
	const row = dayRow("Sat 26 Sep · 3 items");
	pageDay(SATURDAY).open = true;
	await settle();
	expect(row.getAttribute("aria-expanded")).toBe("true");
	pageDay(SATURDAY).open = false;
	await settle();
	expect(row.getAttribute("aria-expanded")).toBe("false");
	expect((row.nextElementSibling as HTMLElement).hidden).toBe(true);
});

test("days unfolded together measure the page once, in the next frame", async () => {
	await openPage(eightThreeTwo(), { hash: "#papers" });
	const measured: Element[] = [];
	const measure = Element.prototype.getBoundingClientRect;
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		function (this: Element) {
			if (this.matches(".entry__title")) measured.push(this);
			return measure.call(this);
		},
	);
	const frame = holdFrames();
	const measuredFor = async (days: string[]) => {
		measured.length = 0;
		for (const day of days) pageDay(day).dispatchEvent(new Event("toggle"));
		await frame();
		return measured.length;
	};
	const forOne = await measuredFor([SATURDAY]);
	expect(forOne).toBeGreaterThan(0);
	expect(await measuredFor([SATURDAY, THURSDAY])).toBe(forOne);
});

test('"Collapse all" is hidden while no older day is open, and shows once one opens from the contents or the page', async () => {
	await openPage(eightThreeTwo());
	expect(collapseAll().hidden).toBe(true);
	dayRow("Sat 26 Sep · 3 items").click();
	await settle();
	expect(collapseAll().hidden).toBe(false);
	pageDay(SATURDAY).open = false;
	await settle();
	expect(collapseAll().hidden).toBe(true);
	pageDay(THURSDAY).open = true;
	await settle();
	expect(collapseAll().hidden).toBe(false);
});

test('"Collapse all" folds every older day, keeps today listed, and hides itself', async () => {
	await openPage(eightThreeTwo());
	dayRow("Sat 26 Sep · 3 items").click();
	dayRow("Thu 24 Sep · 2 items").click();
	await settle();
	collapseAll().click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(false);
	expect(pageDay(THURSDAY).open).toBe(false);
	expect(texts(".contents__day-titles:not([hidden]) li")).toEqual([]);
	expect(texts(".contents__newest li")).toHaveLength(8);
	expect(collapseAll().hidden).toBe(true);
});

test("a permalink into a folded day unfolds it in the page and in the contents, with its title marked", async () => {
	await openPage(eightThreeTwo(), { hash: "#arxiv:2610.00002" });
	await settle();
	expect(pageDay(SATURDAY).open).toBe(true);
	expect(dayRow("Sat 26 Sep · 3 items").getAttribute("aria-expanded")).toBe(
		"true",
	);
	expect(marked()).toEqual(["2610 paper 2"]);
});

test("a permalink to an id that is in no digest loads only the newest month and still draws today's entries", async () => {
	const site = monthFilesOnly(
		siteOf([
			{ date: "2026-09-27", entries: papers("2609", 2) },
			{ date: "2026-08-20", entries: papers("2608", 2) },
		]),
	);
	await openPage(site, { hash: "#arxiv:2501.00000" });
	await settle();
	expect(
		site.requested.filter(
			(path) => path === "data/index.json" || path.startsWith("data/months/"),
		),
	).toEqual(["data/index.json", "data/months/2026-09.json"]);
	expect(texts("section.day .entry__title")).toEqual([
		"2609 paper 1",
		"2609 paper 2",
	]);
});

test("a permalink with broken percent encoding is ignored, and a valid permalink after it still opens its day", async () => {
	await openPage(eightThreeTwo(), { hash: "#url:50%off" });
	await settle();
	expect(document.querySelectorAll("article")).toHaveLength(13);
	expect(pageDay(SATURDAY).open).toBe(false);
	location.hash = "#arxiv:2610.00001";
	await vi.waitFor(() => expect(pageDay(SATURDAY).open).toBe(true));
});

test("an id with a % in it is found as written and as decoded", () => {
	const wanted = document.createElement("article");
	wanted.id = "url:https://example.com/50%off?x=1";
	document.body.append(wanted);
	history.replaceState(null, "", "/#url:https://example.com/50%25off?x=1");
	expect(hashIds()).toEqual([
		"url:https://example.com/50%25off?x=1",
		"url:https://example.com/50%off?x=1",
	]);
	expect(hashTarget()).toBe(wanted);
	history.replaceState(null, "", "/#url:50%off");
	expect(hashIds()).toEqual(["url:50%off", "url:50%off"]);
	expect(hashTarget()).toBeNull();
	history.replaceState(null, "", "/");
	expect(hashIds()).toEqual([]);
});

test("clicking a title in the contents marks it current and goes to its entry", async () => {
	await openPage(
		siteOf([
			{
				date: TODAY,
				entries: [
					...papers("2609", 8),
					newsEntry("n", "The news", {
						id: "url:https://example.com/news/1?ref=feed",
						url: "https://example.com/news/1",
					}),
				],
			},
		]),
	);
	const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
	await goTo("The news");
	expect(marked()).toEqual(["The news"]);
	expect(location.hash).toBe("#url:https://example.com/news/1?ref=feed");
	expect(scrolled).not.toHaveBeenCalledWith(undefined);
});

test("scrolling marks the title that reached the reading line, and moves the mark back when scrolling up", async () => {
	await openPage(eightThreeTwo(), { hash: "#papers" });
	vi.stubGlobal("innerHeight", 800);
	vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(
		5000,
	);
	let scrolled = 0;
	const titles = document.querySelectorAll("main .entry__title");
	titles.forEach((title, index) => {
		title.getBoundingClientRect = () =>
			new DOMRect(0, index * 300 - scrolled, 700, 26);
	});
	const scrollTo = (top: number) => {
		scrolled = top;
		vi.stubGlobal("scrollY", top);
		window.dispatchEvent(new Event("scroll"));
	};
	scrollTo(600);
	expect(marked()).toEqual(["2609 paper 3"]);
	scrollTo(300);
	expect(marked()).toEqual(["2609 paper 2"]);
});

test("the marked title stays in view inside a sidebar shorter than its list", async () => {
	await openPage(eightThreeTwo());
	const list = document.querySelector<HTMLElement>(".contents__list");
	if (list === null) throw new Error("no contents list");
	// Eight 40px rows, 100px shown
	vi.spyOn(list, "clientHeight", "get").mockReturnValue(100);
	vi.spyOn(list, "scrollHeight", "get").mockReturnValue(320);
	list.getBoundingClientRect = () => new DOMRect(0, 50, 250, 100);
	const rowOf = (number: number) => {
		const link = contentsLink(`2609 paper ${number}`);
		const box = () =>
			new DOMRect(0, 50 + (number - 1) * 40 - list.scrollTop, 250, 40);
		link.getBoundingClientRect = box;
		link.getClientRects = () => [box()] as unknown as DOMRectList;
		return box;
	};
	const second = rowOf(2);
	const seventh = rowOf(7);
	await goTo("2609 paper 7");
	expect(seventh().bottom).toBe(150);
	await goTo("2609 paper 2");
	expect(second().top).toBe(50);
});

test("the right arrow key goes to the next entry in the contents' order, and the left arrow back", async () => {
	await openPage(eightThreeTwo());
	await goTo("2609 paper 1");
	const right = press("ArrowRight");
	expect(right.defaultPrevented).toBe(true);
	await vi.waitFor(() => expect(marked()).toEqual(["2609 paper 2"]));
	expect(location.hash).toBe("#arxiv:2609.00002");
	press("ArrowRight");
	await vi.waitFor(() => expect(marked()).toEqual(["2609 paper 3"]));
	press("ArrowRight");
	await vi.waitFor(() => expect(marked()).toEqual(["2609 paper 4"]));
	press("ArrowLeft");
	await vi.waitFor(() => expect(marked()).toEqual(["2609 paper 3"]));
});

test("the left arrow on the first entry and the right arrow on the last entry are left to the browser", async () => {
	await openPage(
		siteOf([
			{ date: TODAY, entries: papers("2609", 3) },
			{ date: SATURDAY, entries: papers("2610", 3) },
		]),
	);
	await goTo("2609 paper 1");
	const hash = location.hash;
	const left = press("ArrowLeft");
	expect(left.defaultPrevented).toBe(false);
	expect(location.hash).toBe(hash);
	await goTo("2609 paper 3");
	const right = press("ArrowRight");
	expect(right.defaultPrevented).toBe(false);
	expect(marked()).toEqual(["2609 paper 3"]);
});

test("the right arrow key continues into an unfolded older day and skips a folded one", async () => {
	await openPage(eightThreeTwo());
	await goTo("2609 paper 8");
	expect(press("ArrowRight").defaultPrevented).toBe(false);
	dayRow("Sat 26 Sep · 3 items").click();
	await settle();
	await goTo("2609 paper 8");
	press("ArrowRight");
	await vi.waitFor(() => expect(marked()).toEqual(["2610 paper 1"]));
});

test("an arrow key with Cmd, Ctrl, Alt or Shift is left to the browser", async () => {
	await openPage(eightThreeTwo());
	await goTo("2609 paper 3");
	for (const modifier of ["metaKey", "ctrlKey", "altKey", "shiftKey"]) {
		const event = press("ArrowRight", { [modifier]: true });
		expect(event.defaultPrevented).toBe(false);
	}
	expect(marked()).toEqual(["2609 paper 3"]);
});

test("an arrow key in a text box, or while a side panel is open, does not move to another entry", async () => {
	await openPage(eightThreeTwo());
	await goTo("2609 paper 3");
	const box = document.createElement("textarea");
	document.body.append(box);
	expect(press("ArrowRight", {}, box).defaultPrevented).toBe(false);
	box.remove();
	const panel = document.createElement("dialog");
	panel.setAttribute("open", "");
	document.body.append(panel);
	expect(press("ArrowRight").defaultPrevented).toBe(false);
	expect(marked()).toEqual(["2609 paper 3"]);
});

test("a wide window shows the contents open, and a narrow one folds them into one row", async () => {
	await openPage(eightThreeTwo());
	expect(
		document.querySelector<HTMLDetailsElement>("details.contents__box")?.open,
	).toBe(true);
	document.body.replaceChildren();
	await openPage(eightThreeTwo(), { narrow: true });
	const box = document.querySelector<HTMLDetailsElement>(
		"details.contents__box",
	);
	expect(box?.open).toBe(false);
	expect(box?.querySelector("summary")?.textContent).toBe("Contents · 8 items");
});

test("the contents fold when the window becomes narrower than 1080px, and open when it is that wide again", () => {
	let width = 1200;
	const listeners = new Set<() => void>();
	vi.stubGlobal("matchMedia", (query: string) => ({
		get matches() {
			const least = /^\(min-width: (\d+)px\)$/.exec(query)?.[1];
			return least !== undefined && width >= Number(least);
		},
		addEventListener: (_type: string, listener: () => void) =>
			listeners.add(listener),
	}));
	const resizeTo = (next: number) => {
		width = next;
		for (const listener of listeners) listener();
	};
	const column = document.createElement("div");
	column.id = "contents";
	document.body.append(column);
	const box = renderContents({ date: TODAY, entries: [] }, [], () => {});
	expect(box.open).toBe(true);
	resizeTo(1079);
	expect(box.open).toBe(false);
	resizeTo(1080);
	expect(box.open).toBe(true);
});

test("on a narrow window a tapped title folds the contents", async () => {
	await openPage(eightThreeTwo(), { narrow: true });
	const box = document.querySelector<HTMLDetailsElement>(
		"details.contents__box",
	);
	if (box === null) throw new Error("no contents");
	box.open = true;
	contentsLink("2609 paper 5").click();
	expect(box.open).toBe(false);
});

// Day's top and scroll target
function placeDay(date: string, top: number) {
	const day = pageDay(date);
	day.style.setProperty("scroll-margin-top", "56px");
	day.getBoundingClientRect = () =>
		({
			top: top,
			bottom: top + 300,
			left: 0,
			right: 400,
			width: 400,
			height: 300,
			x: 0,
			y: top,
			toJSON: () => ({}),
		}) as DOMRect;
	const scrolled = vi.fn();
	day.scrollIntoView = scrolled;
	return scrolled;
}

test("tapping the row of a folded day opens it and brings it to the top", async () => {
	await openPage(eightThreeTwo());
	const scrolled = placeDay(SATURDAY, 900);
	dayRow("Sat 26 Sep · 3 items").click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(true);
	await vi.waitFor(() =>
		expect(scrolled).toHaveBeenCalledWith({ block: "start" }),
	);
});

test("tapping the row of an open day below the top brings it to the top and keeps it open", async () => {
	await openPage(eightThreeTwo());
	const row = dayRow("Sat 26 Sep · 3 items");
	pageDay(SATURDAY).open = true;
	await settle();
	const scrolled = placeDay(SATURDAY, 400);
	row.click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(true);
	expect(row.getAttribute("aria-expanded")).toBe("true");
	await vi.waitFor(() =>
		expect(scrolled).toHaveBeenCalledWith({ block: "start" }),
	);

	// 3 px off: not top
	const again = placeDay(SATURDAY, 59);
	row.click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(true);
	await vi.waitFor(() =>
		expect(again).toHaveBeenCalledWith({ block: "start" }),
	);
});

test("tapping the row of an open day at the top folds it", async () => {
	await openPage(eightThreeTwo());
	const row = dayRow("Sat 26 Sep · 3 items");
	pageDay(SATURDAY).open = true;
	await settle();
	// Within 2 px of top
	const scrolled = placeDay(SATURDAY, 57.5);
	row.click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(false);
	expect(row.getAttribute("aria-expanded")).toBe("false");
	expect(scrolled).not.toHaveBeenCalled();
});

test("on a narrow window, tapping a day row closes Contents", async () => {
	await openPage(eightThreeTwo(), { narrow: true });
	const box = document.querySelector<HTMLDetailsElement>(
		"details.contents__box",
	);
	if (box === null) throw new Error("no contents");
	box.open = true;
	placeDay(SATURDAY, 900);
	dayRow("Sat 26 Sep · 3 items").click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(true);
	expect(box.open).toBe(false);

	// Folding keeps Contents open
	box.open = true;
	placeDay(SATURDAY, 56);
	dayRow("Sat 26 Sep · 3 items").click();
	await settle();
	expect(pageDay(SATURDAY).open).toBe(false);
	expect(box.open).toBe(true);
});

test("a day tapped in Contents during a search draws next", async () => {
	// Five August days to read
	const august = [20, 19, 18, 17, 16].map((day) => ({
		date: `2026-08-${day}`,
		entries: [paperEntry(`2608.000${day}`, `August ${day}`)],
	}));
	const site = monthFilesOnly(
		siteOf([{ date: TODAY, entries: papers("2609", 2) }, ...august]),
	);
	site.owner = ownerState({
		tags: Object.fromEntries(
			august.map((line) => [line.entries[0]?.id, { toRead: true }]),
		),
	});
	await openPage(site, { owner: true });
	const frame = holdFrames();
	pickInSearch("read", "To read");
	pickInSearch("time", "any time");
	await vi.waitFor(() =>
		expect(site.requested).toContain("data/months/2026-08.json"),
	);
	for (let tick = 0; tick < 5; tick++) await settle();
	const drawn = () =>
		august
			.map((line) => line.date)
			.filter((date) => pageDay(date).querySelector("article") !== null);
	expect(drawn()).toEqual([]);

	const tapped = "2026-08-17";
	expect(pageDay(tapped).open).toBe(true);
	placeDay(tapped, 900);
	dayRow(`${shortDayLabel(tapped)} · ${itemCount(1)}`).click();
	await frame();
	expect(drawn()).toEqual([tapped]);
	// The search's order resumes
	await frame();
	expect(drawn()).toEqual(["2026-08-20", tapped]);
	for (let more = 0; more < 5; more++) await frame();
	expect(drawn()).toEqual(august.map((line) => line.date));
});

test("a reload starts again from the top: the hash is dropped and the browser's own scroll restoration is turned off", () => {
	const scrollTo = vi.fn();
	vi.stubGlobal("scrollTo", scrollTo);
	Object.defineProperty(window, "navigation", {
		value: { activation: { navigationType: "reload" } },
		configurable: true,
	});
	history.replaceState(null, "", "/liminal-space/?q=1#arxiv:2609.00002");
	startReloadAtTop();
	expect(history.scrollRestoration).toBe("manual");
	expect(location.hash).toBe("");
	expect(location.search).toBe("?q=1");
	document.dispatchEvent(new Event("DOMContentLoaded"));
	expect(scrollTo).toHaveBeenCalledWith(0, 0);
	window.dispatchEvent(new Event("pagehide"));
	expect(history.scrollRestoration).toBe("auto");
	Reflect.deleteProperty(window, "navigation");
});

test("a reload stays in the view the address names", () => {
	Object.defineProperty(window, "navigation", {
		value: { activation: { navigationType: "reload" } },
		configurable: true,
	});
	history.replaceState(null, "", "/liminal-space/#news");
	startReloadAtTop();
	expect(location.hash).toBe("#news");
	window.dispatchEvent(new Event("pagehide"));
	Reflect.deleteProperty(window, "navigation");
});

test("the hash stays when the page is opened by following a link, and when the browser has no navigation API", () => {
	history.replaceState(null, "", "/liminal-space/#arxiv:2609.00002");
	startReloadAtTop();
	expect(location.hash).toBe("#arxiv:2609.00002");
	Object.defineProperty(window, "navigation", {
		value: { activation: { navigationType: "navigate" } },
		configurable: true,
	});
	startReloadAtTop();
	expect(location.hash).toBe("#arxiv:2609.00002");
	Reflect.deleteProperty(window, "navigation");
});
