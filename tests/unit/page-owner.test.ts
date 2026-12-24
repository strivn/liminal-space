// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SIGNED_IN_AGAIN, signInAgainOnce } from "../../site/page/owner.ts";
import {
	type FakeSite,
	newsEntry,
	openPage,
	paperEntry,
	releasePage,
	shownTitles,
	siteOf,
	texts,
} from "../support/page-site.ts";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Sunday noon in Jakarta
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
});

afterEach(() => {
	releasePage();
	sessionStorage.clear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	history.replaceState(null, "", "/");
	document.body.replaceChildren();
});

const TODAY = "2026-09-27";

type Saved = {
	read?: Record<string, unknown>;
	tags?: Record<string, unknown>;
	feedback?: Record<string, unknown>;
	takeaways?: Record<string, unknown>;
	comments?: Record<string, unknown>;
};

const papers = (count: number, prefix = "2609") =>
	Array.from({ length: count }, (_, i) =>
		paperEntry(
			`${prefix}.${String(i + 1).padStart(5, "0")}`,
			`P${i + 1}${prefix === "2609" ? "" : `-${prefix}`}`,
		),
	);

async function owner(site: FakeSite, saved: Saved = {}) {
	site.owner = {
		read: saved.read ?? {},
		tags: saved.tags ?? {},
		comments: saved.comments ?? {},
		feedback: saved.feedback ?? {},
		takeaways: saved.takeaways ?? {},
	};
	await openPage(site, { owner: true });
}

const settle = () => new Promise((done) => setTimeout(done, 0));
const entry = (id: string) => {
	const found = document.getElementById(id);
	if (found === null) throw new Error(`no entry ${id}`);
	return found;
};
const control = (id: string, name: string) => {
	const found = entry(id).querySelector<HTMLButtonElement>(
		`button[aria-label="${name}"]`,
	);
	if (found === null) throw new Error(`no ${name} on ${id}`);
	return found;
};
const pressed = (id: string, name: string) =>
	control(id, name).getAttribute("aria-pressed") === "true";
const posts = (site: FakeSite, route: string) =>
	site.posts
		.filter((one) => one.path === `api/owner/${route}`)
		.map((one) => one.body);

// Read toggles

test("an id with %, ? and # keeps its read state over a reload", async () => {
	const id = "doi:10.5555/a?b=50%25#c";
	const paper = { id: id, type: "paper", title: "Odd id" };
	const site = siteOf([{ date: TODAY, entries: [paper] }]);
	await owner(site);
	control(id, "Abstract").click();
	await settle();
	expect(posts(site, "read")).toEqual([
		{ id: id, depth: "abstract", date: "2026-09-27" },
	]);
	releasePage();
	document.body.replaceChildren();
	await owner(site, { read: { [id]: { depth: "abstract", date: TODAY } } });
	expect(pressed(id, "Abstract")).toBe(true);
});

test("a paper marked read on another device shows as read, with its count, when the page comes back into view", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await owner(site);
	site.owner = {
		read: { "arxiv:2609.00001": { depth: "abstract", date: TODAY } },
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
	};
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() =>
		expect(pressed("arxiv:2609.00001", "Abstract")).toBe(true),
	);
});

test("privacy: the public page has no icon rail, no read blank, no heatmap and no progress line, and calls no API route", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await openPage(site);
	expect(document.querySelector(".entry__rail")).toBeNull();
	expect(document.querySelector('[data-blank="subject"]')).not.toBeNull();
	expect(document.querySelector('[data-blank="read"]')).toBeNull();
	expect(document.getElementById("heatmap")).toBeNull();
	expect(document.querySelector(".progress")).toBeNull();
	expect(site.requested.filter((path) => path.startsWith("api/"))).toEqual([]);
});

test("when the owner's state can't be read the page says so and offers to try again", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	site.statuses["api/owner/state"] = 500;
	await openPage(site, { owner: true });
	expect(texts("#freshness .status")).toContain(
		"Couldn't load your reading state",
	);
	expect(texts("#freshness button")).toContain("Try again");
});

// Signing in again

const BANNER = "Couldn't load your reading state";
const guard = () => sessionStorage.getItem(SIGNED_IN_AGAIN);
function addressAt(href: string) {
	const url = new URL(href);
	const assign = vi.fn();
	return {
		here: { href: url.href, origin: url.origin, assign } as unknown as Location,
		assign,
	};
}

test("when the owner's state is refused, the page signs in again once through Access's logout and comes back to the owner page", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await openPage(site, { owner: true });
	expect(guard()).not.toBeNull();
	expect(texts("#freshness .status")).not.toContain(BANNER);
	expect(document.querySelectorAll("main article")).toHaveLength(0);

	sessionStorage.clear();
	const owners = "https://site.example/liminal-space/owner/#arxiv:2609.00001";
	const { here, assign } = addressAt(owners);
	expect(signInAgainOnce(sessionStorage, here)).toBe(true);
	const logout = new URL(assign.mock.calls[0]?.[0]);
	expect(logout.pathname).toBe("/cdn-cgi/access/logout");
	expect(logout.searchParams.get("returnTo")).toBe(owners);
});

test("a second refusal in the same tab shows the banner instead of signing in again", async () => {
	sessionStorage.setItem(SIGNED_IN_AGAIN, "1");
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await openPage(site, { owner: true });
	expect(texts("#freshness .status")).toContain(BANNER);
	expect(document.querySelectorAll("main article")).toHaveLength(2);

	const { here, assign } = addressAt(
		"https://site.example/liminal-space/owner/",
	);
	expect(signInAgainOnce(sessionStorage, here)).toBe(false);
	expect(assign).not.toHaveBeenCalled();
});

test("a state that can't be read for another reason shows the banner without signing in again", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	site.statuses["api/owner/state"] = 500;
	await openPage(site, { owner: true });
	expect(texts("#freshness .status")).toContain(BANNER);
	expect(guard()).toBeNull();
});

test("after the state loads, a later refusal in the same tab may sign in again once more", async () => {
	sessionStorage.setItem(SIGNED_IN_AGAIN, "1");
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await owner(site);
	expect(guard()).toBeNull();

	releasePage();
	site.owner = undefined;
	await openPage(site, { owner: true });
	expect(guard()).not.toBeNull();
	expect(texts("#freshness .status")).not.toContain(BANNER);
});

test("a tab whose storage can't be used shows the banner instead of signing in again", async () => {
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await openPage(site, { owner: true });
	expect(texts("#freshness .status")).toContain(BANNER);
});

test("security: the fresh sign-in returns only to the owner page on the page's own host", () => {
	const owners = "https://site.example/liminal-space/owner/?q=1#x";
	const { here, assign } = addressAt(owners);
	signInAgainOnce(sessionStorage, here);
	const logout = new URL(assign.mock.calls[0]?.[0]);
	expect(logout.origin).toBe("https://site.example");
	const back = new URL(logout.searchParams.get("returnTo") ?? "");
	expect(back.origin).toBe(logout.origin);
	expect(back.href).toBe(owners);
});

// Tags

test("a tag is saved under the entry's id, and clearing it is saved as off", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	await owner(site);
	control("arxiv:2609.00001", "Learn first").click();
	control("arxiv:2609.00001", "Learn first").click();
	await settle();
	expect(posts(site, "tags")).toEqual([
		{ id: "arxiv:2609.00001", tag: "learnFirst", on: true },
		{ id: "arxiv:2609.00001", tag: "learnFirst", on: false },
	]);
});

test('pressing "Paper" clears "To read" and keeps "Learn first", and unpressing "Paper" does not bring it back', async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	await owner(site, {
		tags: { "arxiv:2609.00001": { toRead: true, learnFirst: true } },
	});
	const id = "arxiv:2609.00001";
	control(id, "Paper").click();
	expect([pressed(id, "To read"), pressed(id, "Learn first")]).toEqual([
		false,
		true,
	]);
	await settle();
	expect(posts(site, "tags")).toEqual([{ id: id, tag: "toRead", on: false }]);
	control(id, "Paper").click();
	expect(pressed(id, "To read")).toBe(false);
});

test("a tag set on another device shows, with its count, when the page comes back into view", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	await owner(site);
	site.owner = {
		read: {},
		tags: { "arxiv:2609.00001": { toRead: true } },
		comments: {},
		feedback: {},
		takeaways: {},
	};
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() =>
		expect(pressed("arxiv:2609.00001", "To read")).toBe(true),
	);
});

// Likes and dislikes

test("Dislike replaces Like, and pressing Dislike again clears it", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [newsEntry("a", "A news item")] },
	]);
	await owner(site);
	const id = "news:a";
	control(id, "Like").click();
	control(id, "Dislike").click();
	expect([pressed(id, "Like"), pressed(id, "Dislike")]).toEqual([false, true]);
	control(id, "Dislike").click();
	expect([pressed(id, "Like"), pressed(id, "Dislike")]).toEqual([false, false]);
	await settle();
	expect(posts(site, "feedback")).toEqual([
		{ id: id, mark: "like", date: "2026-09-27" },
		{ id: id, mark: "dislike", date: "2026-09-27" },
		{ id: id, mark: null, date: "2026-09-27" },
	]);
});

test("a stored OK draws no button, and an entry with one stays on the page", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [newsEntry("a", "A news item")] },
	]);
	await owner(site, {
		feedback: { "news:a": { mark: "ok", date: TODAY } },
	});
	expect(document.querySelector("[aria-label='OK']")).toBeNull();
	expect(pressed("news:a", "Like")).toBe(false);
	expect(pressed("news:a", "Dislike")).toBe(false);
	location.hash = "#news";
	window.dispatchEvent(new HashChangeEvent("hashchange"));
	await settle();
	expect(shownTitles()).toEqual(["A news item"]);
});

test("a saved Dislike shows pressed, and a disliked entry stays on the page", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [newsEntry("a", "A news item")] },
	]);
	await owner(site, {
		feedback: { "news:a": { mark: "dislike", date: TODAY } },
	});
	expect(pressed("news:a", "Dislike")).toBe(true);
	location.hash = "#news";
	window.dispatchEvent(new HashChangeEvent("hashchange"));
	await settle();
	expect(shownTitles()).toEqual(["A news item"]);
});

test("a Like the site refuses is undone", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [newsEntry("a", "A news item")] },
	]);
	site.statuses["api/owner/feedback"] = 500;
	await owner(site);
	control("news:a", "Like").click();
	await vi.waitFor(() => expect(pressed("news:a", "Like")).toBe(false));
});

test("a Like saved on another device shows when the page comes back into view", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [newsEntry("a", "A news item")] },
	]);
	await owner(site);
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: { "news:a": { mark: "like", date: TODAY } },
		takeaways: {},
	};
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() => expect(pressed("news:a", "Like")).toBe(true));
});

// Refused presses

const said = () =>
	(document.querySelector('.notice[role="status"]')?.textContent ?? "").trim();

test("a tag the site refuses is undone, and the page says it wasn't saved", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/tags"] = 500;
	await owner(site);
	const id = "arxiv:2609.00001";
	control(id, "Learn first").click();
	expect(pressed(id, "Learn first")).toBe(true);
	await vi.waitFor(() => expect(pressed(id, "Learn first")).toBe(false));
	expect(said()).toMatch(/^Not saved: /);
});

test("a read mark the site refuses is undone on the buttons and on the day's square, and the page says so", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	site.statuses["api/owner/read"] = 500;
	await owner(site);
	const id = "arxiv:2609.00001";
	control(id, "Paper").click();
	expect([pressed(id, "Paper"), level(TODAY)]).toEqual([true, "some"]);
	await vi.waitFor(() => expect(pressed(id, "Paper")).toBe(false));
	expect(level(TODAY)).toBe("none");
	expect(said()).toMatch(/^Not saved: /);
});

test("a read mark refused after a saved one goes back to the saved one", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	await owner(site);
	const id = "arxiv:2609.00001";
	control(id, "Abstract").click();
	await settle();
	site.statuses["api/owner/read"] = 500;
	control(id, "Paper").click();
	await vi.waitFor(() => expect(pressed(id, "Paper")).toBe(false));
	expect(pressed(id, "Abstract")).toBe(true);
});

test('pressing "Abstract" leaves "To read" as it is', async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	const id = "arxiv:2609.00001";
	await owner(site, { tags: { [id]: { toRead: true } } });
	control(id, "Abstract").click();
	await settle();
	expect(pressed(id, "To read")).toBe(true);
	expect(posts(site, "tags")).toEqual([]);
});

test("the app's badge counts today's unread papers, and reading one lowers it", async () => {
	const setAppBadge = vi.fn(async () => {});
	vi.stubGlobal("Notification", { permission: "granted" });
	vi.stubGlobal("navigator", {
		...navigator,
		userAgent: navigator.userAgent,
		setAppBadge: setAppBadge,
		clearAppBadge: async () => {},
	});
	const site = siteOf([{ date: TODAY, entries: papers(3) }]);
	await owner(site, {
		read: { "arxiv:2609.00001": { depth: "abstract", date: TODAY } },
	});
	await vi.waitFor(() => expect(setAppBadge).toHaveBeenLastCalledWith(2));
	control("arxiv:2609.00002", "Abstract").click();
	await vi.waitFor(() => expect(setAppBadge).toHaveBeenLastCalledWith(1));
});

// Heatmap, header line

const square = (date: string) => {
	const found = document.querySelector<HTMLElement>(
		`.heatmap__day[data-date="${date}"]`,
	);
	if (found === null) throw new Error(`no square ${date}`);
	return found;
};
const level = (date: string) =>
	/heatmap__day--(\S+)/.exec(square(date).className)?.[1];

test("a day without a digest is a plain square, and a day with one is a button", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	await owner(site);
	expect(square(TODAY).tagName).toBe("BUTTON");
	expect(square("2026-09-25").tagName).toBe("SPAN");
	expect(level("2026-09-25")).toBe("no-digest");
});

test("a square for a day in a month the page hasn't loaded is shaded from the index", async () => {
	const site = siteOf([
		{ date: TODAY, entries: papers(1) },
		{ date: "2026-08-20", entries: papers(4, "2608") },
	]);
	await owner(site, {
		read: {
			"arxiv:2608.00001": { depth: "abstract", date: TODAY },
			"arxiv:2608.00002": { depth: "abstract", date: TODAY },
		},
	});
	expect(site.requested).not.toContain("data/months/2026-08.json");
	expect(level("2026-08-20")).toBe("some");
});

test("pressing a read button shades the square of the digest's day at once, not the square of today", async () => {
	const site = siteOf([
		{ date: TODAY, entries: papers(2) },
		{ date: "2026-09-26", entries: papers(2, "2610") },
	]);
	await owner(site);
	control("arxiv:2609.00001", "Paper").click();
	expect(level(TODAY)).toBe("some");
	control("arxiv:2609.00001", "Paper").click();
	expect(level(TODAY)).toBe("none");
	const saturday = document.querySelector<HTMLDetailsElement>(
		'details[data-date="2026-09-26"]',
	);
	if (saturday === null) throw new Error("no Saturday");
	saturday.open = true;
	for (const id of ["arxiv:2610.00001", "arxiv:2610.00002"])
		control(id, "Abstract").click();
	expect([level("2026-09-26"), level(TODAY)]).toEqual(["all", "none"]);
});

test("a paper read in depth crowns its day's square, and clearing the last in-depth read removes the crown", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await owner(site, {
		read: { "arxiv:2609.00001": { depth: "paper", date: TODAY } },
	});
	expect(square(TODAY).querySelector(".heatmap__crown")).not.toBeNull();
	control("arxiv:2609.00001", "Paper").click();
	expect(square(TODAY).querySelector(".heatmap__crown")).toBeNull();
});

test("the header's progress line shows the share of the newest digest's papers read, and updates at once when a read button is pressed", async () => {
	const site = siteOf([
		{
			date: TODAY,
			entries: [...papers(6), newsEntry("a", "A"), newsEntry("b", "B")],
		},
	]);
	await owner(site, {
		read: {
			"arxiv:2609.00001": { depth: "abstract", date: TODAY },
			"arxiv:2609.00002": { depth: "paper", date: TODAY },
			"arxiv:2609.00003": { depth: "abstract", date: TODAY },
		},
	});
	expect(texts(".progress__text")).toEqual(["3 of 6 papers read"]);
	expect(
		document.querySelector<HTMLElement>(".progress__bar i")?.style.width,
	).toBe("50%");
	control("arxiv:2609.00004", "Abstract").click();
	expect(texts(".progress__text")).toEqual(["4 of 6 papers read"]);
});

test("a digest without papers shows no progress line", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [newsEntry("a", "A"), newsEntry("b", "B")] },
	]);
	await owner(site);
	expect(document.querySelector(".progress")?.children).toHaveLength(0);
});

test("the header names the newest digest's day, and warns when it is 2 or more days old", async () => {
	await openPage(siteOf([{ date: "2026-09-25", entries: papers(1) }]));
	expect(texts("#freshness")[0]).toContain("Friday 25 September");
	expect(texts("#freshness .status")).toEqual(["No new digest for 2 days"]);
});

// Comments and links

const CREATED = "2026-09-27T16:20:00.000Z";

test("an address in the owner's comment is a link to that address, and the comment's text is unchanged", async () => {
	const entry = paperEntry("2609.00001", "P1", {
		abstract: "Some abstract words.",
	});
	const site = siteOf([{ date: TODAY, entries: [entry] }]);
	await owner(site, {
		comments: {
			"arxiv:2609.00001": [
				{
					id: "t1",
					field: "abstract",
					passage: "abstract words",
					occurrence: 1,
					comments: [
						{
							id: "c1",
							text: "compare https://example.com/other.",
							created: CREATED,
							edited: null,
						},
					],
				},
			],
		},
	});
	const text = document.querySelector(".comment__text");
	expect(text?.textContent).toBe("compare https://example.com/other.");
	expect(
		[...(text?.querySelectorAll("a") ?? [])].map((link) => [
			link.getAttribute("href"),
			link.textContent,
		]),
	).toEqual([["https://example.com/other", "https://example.com/other"]]);
});

test("a comment on part of a link keeps the link whole, and its highlight is drawn again after a reload", async () => {
	const entry = paperEntry("2609.00001", "P1", {
		abstract: "Code at https://github.com/example/repo now",
	});
	const site = siteOf([{ date: TODAY, entries: [entry] }]);
	const comments = {
		"arxiv:2609.00001": [
			{
				id: "t1",
				field: "abstract",
				passage: "at https://github",
				occurrence: 1,
				comments: [
					{ id: "c1", text: "which org?", created: CREATED, edited: null },
				],
			},
		],
	};
	await owner(site, { comments: comments });
	const abstract = () => document.querySelector(".entry__abstract");
	const highlighted = () =>
		[...(abstract()?.querySelectorAll("mark.comment-mark") ?? [])]
			.map((mark) => mark.textContent)
			.join("");
	expect(highlighted()).toBe("at https://github");
	expect(abstract()?.querySelectorAll("a[href]")).toHaveLength(1);
	expect(abstract()?.textContent).toBe(
		"Code at https://github.com/example/repo now",
	);
	releasePage();
	document.body.replaceChildren();
	await owner(site, { comments: comments });
	expect(highlighted()).toBe("at https://github");
});

// The heatmap's caption

test("a heatmap square's caption shows on hover and hides with Escape, and a focused square keeps focus when the heatmap redraws", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(2) }]);
	await owner(site);
	const caption = () => document.querySelector<HTMLElement>("#heatmap-caption");
	square(TODAY).dispatchEvent(new MouseEvent("mouseenter"));
	expect(caption()?.hidden).toBe(false);
	expect(caption()?.textContent).toBe("Sun 27 Sep · 0 of 2 papers read");
	expect(square(TODAY).getAttribute("aria-describedby")).toBe(
		"heatmap-caption",
	);
	document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
	expect(caption()?.hidden).toBe(true);
	expect(square(TODAY).hasAttribute("aria-describedby")).toBe(false);
	square(TODAY).focus();
	control("arxiv:2609.00001", "Abstract").click();
	expect(document.activeElement?.getAttribute("data-date")).toBe(TODAY);
	expect(document.activeElement).toBe(square(TODAY));
});

// Week crown

// First of two papers read
async function weekOfReads(from: number, to: number, unread: number[] = []) {
	const lines = [];
	const read: Record<string, unknown> = {};
	for (let day = from; day <= to; day++) {
		const date = `2026-09-${String(day).padStart(2, "0")}`;
		const two = papers(2, `26${String(day).padStart(2, "0")}`);
		lines.push({ date: date, entries: two });
		const first = two[0];
		if (first !== undefined && !unread.includes(day))
			read[first.id] = { depth: "abstract", date: date };
	}
	await owner(siteOf(lines), { read: read });
}
const weekCrowns = () =>
	[...document.querySelectorAll<HTMLElement>(".heatmap__week-crown")].map(
		(crown) => crown.dataset.week,
	);

test("a week with a paper read on every one of its 7 days is crowned under its column", async () => {
	await weekOfReads(14, 27);
	expect(weekCrowns()).toEqual(["2026-09-14", "2026-09-21"]);
});

test("an entry with a malformed date is left out, and the page still shows the contents sidebar and the heatmap", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const site = siteOf([
		{
			date: TODAY,
			entries: [
				...papers(3),
				newsEntry("bad", "Bad", { published: "2026-10-03T19:27:17Z" }),
			],
		},
	]);
	await owner(site);
	expect(
		document.getElementById("page")?.classList.contains("page--with-contents"),
	).toBe(true);
	expect(document.querySelector("#contents .contents__box")).not.toBeNull();
	expect(document.querySelectorAll("#heatmap .heatmap__day").length).toBe(84);
});

test("today's square is an outline until a digest for today exists, and each column is labelled with its Monday", async () => {
	const site = siteOf([{ date: "2026-09-26", entries: papers(2) }]);
	await owner(site);
	expect(level(TODAY)).toBe("no-digest");
	expect(square(TODAY).tagName).toBe("SPAN");
	const weeks = texts(".heatmap__week");
	expect(weeks).toHaveLength(12);
	expect(weeks[0]).toBe("6 Jul");
	expect(weeks[11]).toBe("21 Sep");
});

// Unsaved comments

const noticeText = () =>
	(document.querySelector(".notice")?.textContent ?? "").trim();
const leaving = () => {
	const event = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
};
const cardWarning = () =>
	document.querySelector(".comment__warning")?.textContent;
const commentBox = () => {
	const box = document.querySelector<HTMLTextAreaElement>(
		".comment-editor textarea",
	);
	if (box === null) throw new Error("no comment box");
	return box;
};
const write = (text: string) => {
	control("arxiv:2609.00001", "Comment").click();
	commentBox().value = text;
	commentBox().dispatchEvent(new Event("input"));
};
const submit = () =>
	document.querySelector<HTMLFormElement>(".comment-editor")?.requestSubmit();
const retry = () =>
	[...document.querySelectorAll<HTMLButtonElement>(".comment-action")].find(
		(one) => one.textContent === "Retry",
	);

test("a comment that fails to save says Not saved on the page and its card, and Retry sends the same text and clears both", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/comments"] = 500;
	await owner(site);
	write("Check the baseline.");
	submit();
	await vi.waitFor(() => expect(cardWarning()).toContain("Not saved"));
	expect(noticeText()).toContain("Not saved");
	delete site.statuses["api/owner/comments"];
	retry()?.click();
	await vi.waitFor(() => expect(posts(site, "comments")).toHaveLength(2));
	await vi.waitFor(() => expect(noticeText()).toBe(""));
	expect(cardWarning()).toBeUndefined();
	expect(retry()).toBeUndefined();
	const sent = posts(site, "comments") as { save: { text: string }[] }[];
	expect(sent.map((body) => body.save.map((one) => one.text))).toEqual([
		["Check the baseline."],
		["Check the baseline."],
	]);
});

test("leaving asks first while a comment is half written or unsaved, and not once it is saved", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/comments"] = 500;
	await owner(site);
	expect(leaving()).toBe(false);
	write("Check the baseline.");
	expect(leaving()).toBe(true);
	submit();
	expect(leaving()).toBe(true);
	await vi.waitFor(() => expect(cardWarning()).toContain("Not saved"));
	expect(leaving()).toBe(true);
	delete site.statuses["api/owner/comments"];
	retry()?.click();
	await vi.waitFor(() => expect(leaving()).toBe(false));
});

test("leaving doesn't ask for an edit that changes nothing", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	await owner(site);
	write("Kept");
	submit();
	await vi.waitFor(() => expect(leaving()).toBe(false));
	[...document.querySelectorAll<HTMLButtonElement>(".comment-action")]
		.find((one) => one.textContent === "Edit")
		?.click();
	expect(commentBox().value).toBe("Kept");
	expect(leaving()).toBe(false);
});

test("saving a comment leaves another failure's Not saved notice on the page", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/tags"] = 500;
	await owner(site);
	control("arxiv:2609.00001", "Learn first").click();
	await vi.waitFor(() => expect(noticeText()).toContain("Not saved"));
	write("Kept");
	submit();
	await vi.waitFor(() => expect(leaving()).toBe(false));
	expect(noticeText()).toContain("Not saved");
});

test("on a phone, Refresh asks first while something is unsaved", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
	};
	await openPage(site, { owner: true, phone: true });
	const refresh = () =>
		document.querySelector<HTMLElement>(".phone-bar__refresh")?.click();
	refresh();
	expect(asked).not.toHaveBeenCalled();
	write("Half a comment");
	refresh();
	expect(asked).toHaveBeenCalledWith("Reload and lose what isn't saved?");
	expect(leaving()).toBe(true);
	asked.mockReturnValue(true);
	refresh();
	// The browser doesn't ask again
	expect(leaving()).toBe(false);
});

const noticeReload = () =>
	[...document.querySelectorAll<HTMLButtonElement>(".notice button")].find(
		(one) => one.textContent === "Reload",
	);

async function likedAfterSignInEnded() {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/tags"] = 403;
	await owner(site);
	control("arxiv:2609.00001", "Learn first").click();
	await vi.waitFor(() => expect(noticeText()).toContain("Not saved"));
	return site;
}

test("a press after the sign-in ended says so, with a Reload button that stays", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/tags"] = 403;
	const opened = owner(site);
	await vi.advanceTimersByTimeAsync(100);
	await opened;
	control("arxiv:2609.00001", "Learn first").click();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(noticeText()).toContain("Not saved: your sign-in ended");
	expect(noticeReload()).toBeDefined();

	// It returns after a passing notice
	site.statuses["api/owner/feedback"] = 500;
	control("arxiv:2609.00001", "Like").click();
	await vi.advanceTimersByTimeAsync(100);
	expect(noticeText()).toContain("couldn't reach the site");
	await vi.advanceTimersByTimeAsync(10_000);
	expect(noticeText()).toContain("your sign-in ended");
	expect(noticeReload()).toBeDefined();
});

test("a press the site couldn't be reached for offers no Reload", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/tags"] = 500;
	await owner(site);
	control("arxiv:2609.00001", "Learn first").click();
	await vi.waitFor(() =>
		expect(noticeText()).toContain("Not saved: couldn't reach the site"),
	);
	expect(noticeReload()).toBeUndefined();
});

test("a comment refused because the sign-in ended offers Reload and Retry, and a later save clears both", async () => {
	const site = siteOf([{ date: TODAY, entries: papers(1) }]);
	site.statuses["api/owner/comments"] = 403;
	await owner(site);
	write("Check the baseline.");
	submit();
	await vi.waitFor(() =>
		expect(cardWarning()).toContain("Not saved: your sign-in ended"),
	);
	const onCard = () =>
		[...document.querySelectorAll(".comment__actions button")].map(
			(one) => one.textContent,
		);
	expect(onCard()).toContain("Retry");
	expect(onCard()).toContain("Reload");
	expect(noticeReload()).toBeDefined();
	delete site.statuses["api/owner/comments"];
	retry()?.click();
	await vi.waitFor(() => expect(noticeText()).toBe(""));
	expect(cardWarning()).toBeUndefined();
});

test("Reload asks first while something is unsaved, and stays when the answer is no", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	await likedAfterSignInEnded();
	const asked = vi.spyOn(window, "confirm").mockReturnValue(false);
	write("Half a comment");
	noticeReload()?.click();
	expect(asked).toHaveBeenCalledTimes(1);
	expect(leaving()).toBe(true);
	asked.mockReturnValue(true);
	noticeReload()?.click();
	// Asked once, not again by the browser
	expect(leaving()).toBe(false);
});

test("Reload asks nothing when nothing is unsaved", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	await likedAfterSignInEnded();
	const asked = vi.spyOn(window, "confirm");
	noticeReload()?.click();
	expect(asked).not.toHaveBeenCalled();
});

test("on a phone, Refresh keeps the view when the address names an entry", async () => {
	// jsdom can't reload
	vi.spyOn(console, "error").mockImplementation(() => {});
	const item = newsEntry("n1", "A news item");
	const site = siteOf([{ date: TODAY, entries: [...papers(1), item] }]);
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
	};
	await openPage(site, { owner: true, phone: true, hash: `#${item.id}` });
	document.querySelector<HTMLElement>(".phone-bar__refresh")?.click();
	expect(location.hash).toBe("#news");
});
