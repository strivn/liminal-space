// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { itemCount, shortDayLabel } from "../../site/page/days.ts";
import { createMonths, type MonthsDeps } from "../../site/page/months.ts";
import type { PageModel } from "../../site/page/page-model.ts";
import type { Day } from "../../site/page/types.ts";
import {
	type FakeSite,
	holdFrames,
	loadKatex,
	monthFilesOnly,
	newsEntry,
	openPage,
	paperEntry,
	pickInSearch,
	releasePage,
	shownTitles,
	siteOf,
	texts,
	unloadKatex,
} from "../support/page-site.ts";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-10-16T05:00:00Z"));
});

afterEach(() => {
	releasePage();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	unloadKatex();
	document.body.replaceChildren();
});

// These tests load month files
const monthSite = (lines: Parameters<typeof siteOf>[0]) =>
	monthFilesOnly(siteOf(lines));

const OCT = paperEntry("2610.00001", "October paper");
const SEP_A = paperEntry("2609.00001", "September paper A");
const SEP_B = paperEntry("2609.00002", "September paper B");
const AUG = paperEntry("2608.00001", "August paper");

function threeMonths() {
	return monthSite([
		{ date: "2026-10-16", entries: [OCT] },
		{ date: "2026-09-20", entries: [SEP_A] },
		{ date: "2026-09-19", entries: [SEP_B] },
		{ date: "2026-08-30", entries: [AUG] },
	]);
}

function dayDetails(date: string) {
	const day = document.querySelector<HTMLDetailsElement>(
		`details[data-date="${date}"]`,
	);
	if (day === null) throw new Error(`no day ${date}`);
	return day;
}

async function unfold(date: string) {
	const day = dayDetails(date);
	const errorBefore = day.querySelector(".day__error");
	day.open = true;
	await vi.waitFor(() => {
		const error = day.querySelector(".day__error");
		expect(
			day.querySelector("article") ?? (error !== errorBefore && error),
		).toBeTruthy();
	});
	return day;
}

async function fold(date: string) {
	dayDetails(date).open = false;
	await new Promise((done) => setTimeout(done, 0));
}

test("opening the page requests the index and the newest month, and no other month file", async () => {
	const site = threeMonths();
	await openPage(site);
	expect(
		site.requested.filter(
			(path) => path === "data/index.json" || path.startsWith("data/months/"),
		),
	).toEqual(["data/index.json", "data/months/2026-10.json"]);
	const rows = [...document.querySelectorAll("main details.day")].map((day) =>
		day.getAttribute("data-date"),
	);
	expect(rows).toEqual(["2026-09-20", "2026-09-19", "2026-08-30"]);
	expect(document.querySelectorAll("main details.day article")).toHaveLength(0);
});

test("unfolding two days of one older month loads that month once", async () => {
	const site = threeMonths();
	await openPage(site);
	await unfold("2026-09-20");
	await unfold("2026-09-19");
	expect(
		site.requested.filter((path) => path === "data/months/2026-09.json"),
	).toHaveLength(1);
	expect(site.requested).not.toContain("data/months/2026-08.json");
	expect(texts('details[data-date="2026-09-19"] .entry__title')).toEqual([
		"September paper B",
	]);
});

test("a month that fails to load shows an error in its unfolded day, and unfolding the day again draws it", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const site = threeMonths();
	site.statuses["data/months/2026-09.json"] = 500;
	await openPage(site);
	const day = await unfold("2026-09-20");
	expect(day.querySelector(".day__error")?.textContent).toContain(
		"Couldn't load this day",
	);
	expect(day.querySelector("article")).toBeNull();
	// October's own day is drawn
	expect(texts("section.day .entry__title")).toEqual(["October paper"]);

	delete site.statuses["data/months/2026-09.json"];
	await fold("2026-09-20");
	await unfold("2026-09-20");
	expect(day.querySelector(".day__error")).toBeNull();
	expect(texts('details[data-date="2026-09-20"] .entry__title')).toEqual([
		"September paper A",
	]);
});

test("a month file replaced by a newer deploy is found through a fresh index", async () => {
	const site = threeMonths();
	await openPage(site);
	const index = site.index as { months: Record<string, string> };
	index.months["2026-09"] = "months/2026-09.new.json";
	site.files["data/months/2026-09.new.json"] =
		site.files["data/months/2026-09.json"];
	delete site.files["data/months/2026-09.json"];
	await unfold("2026-09-20");
	expect(site.requested.slice(-3)).toEqual([
		"data/months/2026-09.json",
		"data/index.json",
		"data/months/2026-09.new.json",
	]);
	expect(texts('details[data-date="2026-09-20"] .entry__title')).toEqual([
		"September paper A",
	]);
});

test("after a month fails to load, unfolding its day again fetches the month file again", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const site = threeMonths();
	site.statuses["data/months/2026-09.json"] = 500;
	await openPage(site);
	await unfold("2026-09-20");
	await fold("2026-09-20");
	await unfold("2026-09-20");
	expect(
		site.requested.filter((path) => path === "data/months/2026-09.json"),
	).toHaveLength(2);
});

const BROKEN: [string, (site: FakeSite) => void][] = [
	[
		"data/index.json is missing",
		(site) => (site.statuses["data/index.json"] = 404),
	],
	[
		"data/index.json isn't JSON",
		(site) => (site.raw["data/index.json"] = "<html>not json</html>"),
	],
	[
		"the newest month's file is missing",
		(site) => (site.statuses["data/months/2026-10.json"] = 404),
	],
	[
		"the newest month's file isn't JSON",
		(site) => (site.raw["data/months/2026-10.json"] = "nope"),
	],
];
for (const [problem, apply] of BROKEN) {
	test(`when ${problem}, the page says "Couldn't load digests" instead of staying blank`, async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const site = threeMonths();
		apply(site);
		await openPage(site);
		expect(texts("#digests > *")).toEqual([
			"Couldn't load digests",
			"Try again",
		]);
		expect(document.getElementById("heatmap")?.children).toHaveLength(0);
		expect(
			document
				.getElementById("page")
				?.classList.contains("page--with-contents"),
		).toBe(false);
		expect(document.getElementById("digests")?.hasAttribute("aria-busy")).toBe(
			false,
		);
	});
}

test("a page with no digests says so, with one centred column and no heatmap squares", async () => {
	await openPage(monthSite([]));
	expect(texts("#digests")).toEqual(["No digests yet"]);
	expect(
		document.getElementById("page")?.classList.contains("page--with-contents"),
	).toBe(false);
	expect(document.getElementById("heatmap")).toBeNull();
});

test("every day is an h2 holding its date, the older ones inside their summary, and every entry title is an h3", async () => {
	const site = monthSite([
		{ date: "2026-10-16", entries: [OCT] },
		{ date: "2026-10-15", entries: [paperEntry("2610.00002", "Yesterday")] },
		{ date: "2026-10-13", entries: [paperEntry("2610.00003", "Earlier")] },
	]);
	await openPage(site);
	expect(texts("#digests h2")).toEqual([
		"Friday 16 October",
		"Thursday 15 October",
		"Tuesday 13 October",
	]);
	expect(document.querySelectorAll("main details > summary > h2")).toHaveLength(
		2,
	);
	expect(
		[...document.querySelectorAll("article .entry__title")].every(
			(title) => title.tagName === "H3",
		),
	).toBe(true);
});

const UNDRAWABLE: [string, Record<string, unknown>, string][] = [
	[
		"a published time",
		{ published: "2026-10-03T19:27:17Z" },
		"published isn't YYYY-MM-DD",
	],
];
for (const [problem, change, reason] of UNDRAWABLE) {
	test(`an entry the page can't draw is left out and named in the warning, without a link: ${problem}`, async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const bad = {
			...newsEntry("9", "Broken news", { url: "https://example.com/news/9" }),
			...change,
		};
		const site = monthSite([
			{
				date: "2026-10-16",
				entries: [
					paperEntry("2610.00001", "One"),
					paperEntry("2610.00002", "Two"),
					paperEntry("2610.00003", "Three"),
					bad,
				],
			},
		]);
		await openPage(site);
		expect(texts("section.day .entry__title")).toEqual(["One", "Two", "Three"]);
		expect(texts(".skipped summary")).toEqual(["1 entry couldn't be shown"]);
		expect(texts(".skipped li")).toEqual([`news:9: ${reason}`]);
		expect(texts(".contents__newest a")).toEqual(["One", "Two", "Three"]);
		expect(warn).toHaveBeenCalledWith(`Not shown: news:9: ${reason}`);
		// Warning names entries, links nothing
		expect(document.querySelector(".skipped a")).toBeNull();
	});
}

test("entries left out of an older month are added to the header's warning when that month loads", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const site = monthSite([
		{
			date: "2026-10-16",
			entries: [paperEntry("2610.00009", "Bad", { published: "x" })],
		},
		{ date: "2026-10-15", entries: [OCT] },
		{
			date: "2026-09-20",
			entries: [SEP_A, newsEntry("y", "Bad news", { authors: "Cy Writer" })],
		},
	]);
	await openPage(site);
	expect(texts(".skipped summary")).toEqual(["1 entry couldn't be shown"]);
	await unfold("2026-09-20");
	expect(texts(".skipped summary")).toEqual(["2 entries couldn't be shown"]);
	expect(texts(".skipped li")).toEqual([
		"arxiv:2610.00009: published isn't YYYY-MM-DD",
		"news:y: authors isn't a list",
	]);
});

test("a folded day's math is typeset when the day first unfolds", async () => {
	const site = monthSite([
		{ date: "2026-10-16", entries: [OCT] },
		{
			date: "2026-10-15",
			entries: [paperEntry("2610.00002", "Sorting in $O(n^2)$ time")],
		},
	]);
	loadKatex();
	await openPage(site);
	const day = dayDetails("2026-10-15");
	expect(day.querySelector(".entry__title")?.textContent).toBe(
		"Sorting in $O(n^2)$ time",
	);
	expect(day.querySelector(".katex")).toBeNull();
	day.open = true;
	await vi.waitFor(() =>
		expect(day.querySelector(".entry__title .katex")).not.toBeNull(),
	);
});

// Six days of one month, one paper each
const SIX_DAYS = [16, 15, 14, 13, 12, 11].map((day, index) => ({
	date: `2026-10-${day}`,
	entries: [paperEntry(`2610.0000${index + 1}`, `Paper of the ${day}th`)],
}));
const SIX_DATES = SIX_DAYS.map((day) => day.date);

function drawnDates() {
	return [...document.querySelectorAll<HTMLElement>("#digests > [data-date]")]
		.filter((day) => day.querySelector("article") !== null)
		.map((day) => day.dataset.date);
}

function listedDates() {
	return [
		...document.querySelectorAll<HTMLElement>("#digests > [data-date]"),
	].map((day) => day.dataset.date);
}

test("opening the page draws the newest 3 days first, and the rest of the newest month after the first paint", async () => {
	const site = monthSite(SIX_DAYS);
	await openPage(site, { firstPaint: true });
	expect(listedDates()).toEqual(SIX_DATES);
	expect(drawnDates()).toEqual(SIX_DATES.slice(0, 3));
	await vi.waitFor(() => expect(drawnDates()).toEqual(SIX_DATES));
	// One file serves the whole month
	expect(
		site.requested.filter((path) => path.startsWith("data/months/")),
	).toEqual(["data/months/2026-10.json"]);
});

test("Contents and the heatmap list every day of the month before all of them are drawn", async () => {
	const site = monthSite(SIX_DAYS);
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
	};
	await openPage(site, { owner: true, firstPaint: true });
	expect(drawnDates()).toEqual(SIX_DATES.slice(0, 3));
	expect(texts(".contents__day")).toEqual(
		SIX_DATES.slice(1).map(
			(date) => `${shortDayLabel(date)} · ${itemCount(1)}`,
		),
	);
	for (const date of SIX_DATES) {
		const square = document.querySelector(`.heatmap__day[data-date="${date}"]`);
		expect(square?.tagName, date).toBe("BUTTON");
	}
	await vi.waitFor(() => expect(drawnDates()).toEqual(SIX_DATES));
});

test("a permalink to a day not drawn yet opens on its entry", async () => {
	const scrolled = vi.fn();
	HTMLElement.prototype.scrollIntoView = scrolled;
	try {
		await openPage(monthSite(SIX_DAYS), {
			hash: "#arxiv:2610.00006",
			firstPaint: true,
		});
		await vi.waitFor(() => {
			const entry = document.getElementById("arxiv:2610.00006");
			expect(entry).not.toBeNull();
			expect(scrolled.mock.contexts).toContain(entry);
		});
		expect(dayDetails("2026-10-11").open).toBe(true);
		await vi.waitFor(() => expect(drawnDates()).toEqual(SIX_DATES));
	} finally {
		Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
	}
});

test("the days of the newest month drawn after the first paint stay folded", async () => {
	await openPage(monthSite(SIX_DAYS), { firstPaint: true });
	await vi.waitFor(() => expect(drawnDates()).toEqual(SIX_DATES));
	expect(document.querySelectorAll("#digests > details.day")).toHaveLength(5);
	expect(
		document.querySelectorAll("#digests > details.day[open]"),
	).toHaveLength(0);
});

test("keys that move between entries reach the days drawn after the first paint", async () => {
	await openPage(monthSite(SIX_DAYS), { firstPaint: true });
	await vi.waitFor(() => expect(drawnDates()).toEqual(SIX_DATES));
	dayDetails("2026-10-13").open = true;
	location.hash = "#arxiv:2610.00001";
	await vi.waitFor(() =>
		expect(document.getElementById("digests")?.hidden).toBe(false),
	);
	expect(texts('.contents a[aria-current="true"]')).toEqual([
		"Paper of the 16th",
	]);
	const right = new KeyboardEvent("keydown", {
		key: "ArrowRight",
		bubbles: true,
		cancelable: true,
	});
	document.body.dispatchEvent(right);
	expect(right.defaultPrevented).toBe(true);
	await vi.waitFor(() =>
		expect(texts('.contents a[aria-current="true"]')).toEqual([
			"Paper of the 13th",
		]),
	);
	expect(location.hash).toBe("#arxiv:2610.00004");
});

const SEP_C = paperEntry("2609.00003", "September paper C");
const SEP_D = paperEntry("2609.00004", "September paper D");
const AUG_B = paperEntry("2608.00002", "August paper B");

async function ownerPage(site: FakeSite, tags: Record<string, unknown> = {}) {
	site.owner = {
		read: {},
		tags: tags,
		comments: {},
		feedback: {},
		takeaways: {},
	};
	await openPage(site, { owner: true });
}

// Runs frames, counting drawn days
async function framesUntil(
	frame: () => Promise<void>,
	drawn: () => string[],
	done: (dates: string[]) => boolean,
) {
	const counts = [drawn().length];
	for (let tries = 0; tries < 30 && !done(drawn()); tries++) {
		await frame();
		counts.push(drawn().length);
	}
	return counts;
}

function holdMonth(file: string) {
	const real = globalThis.fetch;
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async (path: string, init?: RequestInit) => {
			if (path.endsWith(file)) await held;
			return real(path, init);
		}),
	);
	return release;
}

const olderDrawn = () =>
	drawnDates().filter(
		(date): date is string => date !== undefined && date !== "2026-10-16",
	);
const looking = () =>
	document.querySelector<HTMLElement>(".search__looking")?.hidden;

test("a search across months draws only the matching older days, one per frame", async () => {
	const SEP_A2 = paperEntry("2609.00009", "September paper A2");
	await ownerPage(
		monthSite([
			{ date: "2026-10-16", entries: [OCT] },
			{ date: "2026-09-20", entries: [SEP_A, SEP_A2] },
			{ date: "2026-09-19", entries: [SEP_B] },
			{ date: "2026-09-18", entries: [SEP_C] },
			{ date: "2026-08-30", entries: [AUG] },
			{ date: "2026-08-29", entries: [AUG_B] },
		]),
		{
			[OCT.id]: { toRead: true },
			[SEP_A.id]: { toRead: true },
			[SEP_C.id]: { toRead: true },
			[AUG.id]: { toRead: true },
		},
	);
	const frame = holdFrames();
	pickInSearch("read", "To read");
	pickInSearch("time", "any time");
	const counts = await framesUntil(
		frame,
		olderDrawn,
		(dates) => dates.length >= 3,
	);
	const steps = counts.slice(1).map((count, i) => count - (counts[i] ?? 0));
	expect(Math.max(...steps), `days drawn per frame: ${counts}`).toBe(1);
	// A few more frames
	for (let more = 0; more < 5; more++) await frame();
	expect(olderDrawn()).toEqual(["2026-09-20", "2026-09-18", "2026-08-30"]);
	expect(shownTitles()).toEqual([
		"October paper",
		"September paper A",
		"September paper C",
		"August paper",
	]);
});

test("a replaced search stops drawing the days it no longer wants", async () => {
	const september = [SEP_A, SEP_B, SEP_C, SEP_D];
	await ownerPage(
		monthSite([
			{ date: "2026-10-16", entries: [OCT] },
			...september.map((entry, i) => ({
				date: `2026-09-${20 - i}`,
				entries: [entry],
			})),
			{ date: "2026-08-30", entries: [AUG] },
		]),
		Object.fromEntries(
			[OCT, ...september, AUG].map((entry) => [entry.id, { toRead: true }]),
		),
	);
	const frame = holdFrames();
	const septemberDrawn = () =>
		olderDrawn().filter((date) => date.startsWith("2026-09"));
	pickInSearch("read", "To read");
	pickInSearch("time", "any time");
	await framesUntil(frame, septemberDrawn, (dates) => dates.length >= 1);
	expect(septemberDrawn()).toHaveLength(1);

	pickInSearch("time", "in August");
	await framesUntil(frame, olderDrawn, (dates) => dates.includes("2026-08-30"));
	for (let more = 0; more < 10; more++) await frame();
	expect(septemberDrawn()).toHaveLength(1);
	expect(olderDrawn()).toContain("2026-08-30");
	expect(shownTitles()).toEqual(["August paper"]);
	expect(looking()).toBe(true);
});

test("a month that fails to load shows Couldn't load this day on its matching days", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const site = monthSite([
		{ date: "2026-10-16", entries: [OCT] },
		{ date: "2026-09-20", entries: [SEP_A] },
		{ date: "2026-09-19", entries: [SEP_B] },
		{ date: "2026-08-30", entries: [AUG] },
	]);
	site.statuses["data/months/2026-09.json"] = 500;
	await ownerPage(site, {
		[OCT.id]: { toRead: true },
		[SEP_A.id]: { toRead: true },
		[AUG.id]: { toRead: true },
	});
	const release = holdMonth("data/months/2026-09.json");
	pickInSearch("read", "To read");
	pickInSearch("time", "any time");
	await new Promise((done) => setTimeout(done, 50));
	expect(looking()).toBe(false);

	release();
	await vi.waitFor(() =>
		expect(texts('details[data-date="2026-09-20"] .day__error')).toEqual([
			"Couldn't load this day",
		]),
	);
	await vi.waitFor(() => expect(olderDrawn()).toEqual(["2026-08-30"]));
	await vi.waitFor(() => expect(looking()).toBe(true));
	const unmatched = dayDetails("2026-09-19");
	expect(unmatched.querySelector(".day__error")).toBeNull();
	expect(unmatched.querySelector("article")).toBeNull();
});

test("opening one older day draws only that day", async () => {
	const site = threeMonths();
	await openPage(site);
	await unfold("2026-09-20");
	expect(texts('details[data-date="2026-09-20"] .entry__title')).toEqual([
		"September paper A",
	]);
	// Give a stray day time
	await new Promise((done) => setTimeout(done, 100));
	expect(dayDetails("2026-09-19").querySelector("article")).toBeNull();

	await unfold("2026-09-19");
	expect(texts('details[data-date="2026-09-19"] .entry__title')).toEqual([
		"September paper B",
	]);
	expect(
		site.requested.filter((path) => path === "data/months/2026-09.json"),
	).toHaveLength(1);
});

test("the shelf still draws a whole month", async () => {
	const site = threeMonths();
	site.owner = {
		read: {
			[SEP_B.id]: { depth: "abstract", date: "2026-10-01" },
			[AUG.id]: { depth: "abstract", date: "2026-10-01" },
		},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
	};
	await openPage(site, { owner: true });
	document.querySelector<HTMLButtonElement>(".shelf__title")?.click();
	await vi.waitFor(() =>
		expect(olderDrawn()).toEqual(["2026-09-20", "2026-09-19"]),
	);
	expect(texts(".shelf li a")).toContain("September paper A");
	expect(dayDetails("2026-08-30").querySelector("article")).toBeNull();
});

// Four September days, one paper
const SEPTEMBER = [20, 19, 18, 17].map((day, i) => ({
	date: `2026-09-${day}`,
	entries: [paperEntry(`2609.0002${i}`, `September ${day}`)],
}));
const septemberId = (day: number) =>
	SEPTEMBER.find((line) => line.date === `2026-09-${day}`)?.entries[0]?.id ??
	"";

function articlesOf(day: Day) {
	return day.entries.map((entry) => {
		const article = document.createElement("article");
		article.textContent = entry.id;
		return article;
	});
}

// Months alone, frames run freely
function monthsAlone(deps: Partial<MonthsDeps>) {
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
		setTimeout(() => callback(performance.now()), 0),
	);
	const newest = { date: "2026-10-16", entries: [OCT] } as unknown as Day;
	const model: PageModel = {
		newest: newest,
		newestSection: document.createElement("section"),
		newestDate: newest.date,
		today: newest.date,
		olderPairs: [],
		header: document.createElement("header"),
		skipped: [],
		warning: null,
	};
	const months = createMonths(model, {
		loadMonth: async () => SEPTEMBER,
		dayEntries: articlesOf,
		drawComments: () => {},
		collectContents: () => {},
		countDays: () => {},
		redraw: () => {},
		refilter: () => {},
		filterDay: () => {},
		...deps,
	});
	const main = document.createElement("main");
	document.body.append(main);
	months.drawDays(
		main,
		[newest],
		SEPTEMBER.map((line) => ({
			date: line.date,
			month: "2026-09",
			entries: line.entries.map((entry) => ({
				id: entry.id,
				type: entry.type,
			})),
		})),
	);
	return months;
}

function settled(promise: Promise<void>) {
	const state = { settled: false };
	promise.then(
		() => (state.settled = true),
		() => (state.settled = true),
	);
	return state;
}

test("a day that throws while drawing shows Couldn't load this day and the rest still draw", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const months = monthsAlone({
		dayEntries: (day) => {
			if (day.date === "2026-09-19") throw new Error("undrawable day");
			return articlesOf(day);
		},
		filterDay: (pair) => {
			if (pair.day.date === "2026-09-18") throw new Error("unfilterable day");
		},
	});
	const load = settled(
		months.loadMonths(
			["2026-09"],
			new Set(SEPTEMBER.map((line) => line.entries[0]?.id ?? "")),
		),
	);
	await vi.waitFor(() => expect(load.settled).toBe(true));
	for (const date of ["2026-09-19", "2026-09-18"])
		expect(texts(`details[data-date="${date}"] .day__error`), date).toEqual([
			"Couldn't load this day",
		]);
	for (const date of ["2026-09-20", "2026-09-17"]) {
		expect(dayDetails(date).querySelector("article"), date).not.toBeNull();
		expect(dayDetails(date).querySelector(".day__error"), date).toBeNull();
	}
});

test("Search stops saying it is looking even when redrawing throws", async () => {
	const error = vi.spyOn(console, "error").mockImplementation(() => {});
	await ownerPage(threeMonths(), {
		[OCT.id]: { toRead: true },
		[SEP_A.id]: { toRead: true },
		[AUG.id]: { toRead: true },
	});
	pickInSearch("read", "To read");
	pickInSearch("time", "any time");
	expect(looking()).toBe(false);
	// Redraw throws from now
	document.querySelector(".phone-bar__progress")?.remove();
	await vi.waitFor(() =>
		expect(olderDrawn()).toEqual(["2026-09-20", "2026-08-30"]),
	);
	await vi.waitFor(() => expect(looking()).toBe(true));
	expect(error).toHaveBeenCalled();
});

test("a replaced search's load settles", async () => {
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	const months = monthsAlone({
		loadMonth: async () => {
			await held;
			return SEPTEMBER;
		},
	});
	const first = settled(
		months.loadMonths(["2026-09"], new Set([septemberId(20)])),
	);
	const second = settled(
		months.loadMonths(["2026-09"], new Set([septemberId(17)])),
	);
	release();
	await vi.waitFor(() => expect(second.settled).toBe(true));
	expect(first.settled).toBe(true);
	expect(dayDetails("2026-09-20").querySelector("article")).toBeNull();
});
