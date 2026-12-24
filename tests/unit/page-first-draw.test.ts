// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	openPage,
	paperEntry,
	releasePage,
	siteOf,
	texts,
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
	document.body.replaceChildren();
});

const topics = (name: string) => ({
	openalex: { topics: [{ name: name, field: "Computer Science" }] },
});
const PAPERS = [1, 2, 3, 4].map((n) =>
	paperEntry(
		`2610.0000${n}`,
		`Paper ${n}`,
		topics(n === 1 ? "Robotics" : "Speech"),
	),
);

// Newest first, one paper a day
function fourDays() {
	return siteOf(
		PAPERS.map((paper, at) => ({
			date: `2026-10-${16 - at}`,
			entries: [paper],
		})),
	);
}

function held() {
	let release = () => {};
	const promise = new Promise<void>((done) => {
		release = done;
	});
	return { promise: promise, release: release };
}

const MONTH = "data/months/2026-10.json";
const tally = () => texts(".search__tally")[0] ?? "";
const drawnCount = () => document.querySelectorAll("#digests article").length;
// Folded days count as shown
const unfiltered = () =>
	[...document.querySelectorAll("#digests article")]
		.filter((article) => article.closest("[hidden]") === null)
		.map((article) => article.querySelector(".entry__title")?.textContent);

test("the first papers are drawn before the month's file and the search file arrive", async () => {
	const site = fourDays();
	const month = held();
	const search = held();
	site.holds[MONTH] = month.promise;
	site.holds["data/search.json"] = search.promise;
	await openPage(site, { firstPaint: true });
	expect(texts("#digests article .entry__title")).toEqual([
		"Paper 1",
		"Paper 2",
		"Paper 3",
	]);
	expect(texts("#digests .loading")).toEqual([]);
	month.release();
	await vi.waitFor(() => expect(drawnCount()).toBe(4));
	search.release();
});

test("until the search file arrives, Search says topics are loading and a picked topic applies when it does", async () => {
	const site = fourDays();
	const search = held();
	site.holds["data/search.json"] = search.promise;
	await openPage(site, { firstPaint: true, hash: "#papers" });
	expect(tally()).toBe("Topics and venues are still loading…");
	const topic = document.querySelector<HTMLElement>(
		'article [data-subject="t:Robotics"]',
	);
	if (topic === null) throw new Error("no topic button");
	topic.click();
	expect(unfiltered()).toContain("Paper 2");
	search.release();
	await vi.waitFor(() => expect(unfiltered()).toEqual(["Paper 1"]));
	expect(tally()).toContain("1 of 4 entries");
});

test("without a small file that matches the index, the first papers come from the month's file", async () => {
	for (const newest of [undefined, { lines: [] }, { lines: "no" }]) {
		const site = fourDays();
		if (newest === undefined) delete site.files["data/newest.json"];
		else site.files["data/newest.json"] = newest;
		await openPage(site);
		expect(site.requested).toContain(MONTH);
		expect(drawnCount()).toBe(4);
		releasePage();
	}
});

test("when the month's file fails after the first drawing, its days say so and unfolding one tries again", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const site = fourDays();
	site.statuses[MONTH] = 503;
	await openPage(site);
	const day = document.querySelector<HTMLDetailsElement>(
		'details[data-date="2026-10-13"]',
	);
	if (day === null) throw new Error("no day");
	expect(day.querySelector(".day__error")?.textContent).toContain(
		"Couldn't load this day",
	);
	expect(drawnCount()).toBe(3);
	delete site.statuses[MONTH];
	day.open = true;
	await vi.waitFor(() => expect(day.querySelector("article")).not.toBeNull());
});

test("entries left out of the rest of the newest month join the warning, each once", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const broken = (id: string) => ({ id: id, type: "paper" });
	const site = siteOf([
		{ date: "2026-10-16", entries: [PAPERS[0], broken("first")] },
		{ date: "2026-10-15", entries: [PAPERS[1]] },
		{ date: "2026-10-14", entries: [PAPERS[2]] },
		{ date: "2026-10-13", entries: [PAPERS[3], broken("later")] },
	] as Parameters<typeof siteOf>[0]);
	await openPage(site);
	expect(texts(".skipped li")).toEqual([
		"first: it has no title",
		"later: it has no title",
	]);
});

test("a page that can't load shows no loading line", async () => {
	const site = fourDays();
	site.statuses["data/index.json"] = 503;
	await openPage(site);
	expect(texts("#digests .loading")).toEqual([]);
	expect(texts("#digests")[0]).toContain("Couldn't load digests");
});
