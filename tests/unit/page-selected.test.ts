// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { openingView } from "../../site/page/selected.ts";
import {
	listedTitles as contentsTitles,
	type FakeSite,
	newsEntry,
	openPage,
	ownerState,
	paperEntry,
	releasePage,
	settle,
	shownTitles,
	siteOf,
	texts,
	usePage,
} from "../support/page-site.ts";

usePage();

const TODAY = "2026-09-27";

type Entry = ReturnType<typeof paperEntry>;

// Pushes older days off the page
const BETWEEN = ["2026-09-26", "2026-09-25"].map((date) => ({
	date: date,
	entries: [paperEntry(`2609.${date.slice(8)}000`, `Filler ${date}`)],
}));

const aboutTopic = (entry: Entry, topic: string): Entry => ({
	...entry,
	openalex: {
		topics: [{ name: topic, field: "Computer science", score: 0.9 }],
		keywords: [],
	},
});

function publicMarks(
	site: FakeSite,
	marks: { entry: Entry; date: string; note?: string }[],
) {
	site.files["data/selected.json"] = {
		papers: marks.map((mark) => ({
			entry: mark.entry,
			date: mark.date,
			note: mark.note ?? "",
		})),
	};
}

function ownerMarks(
	site: FakeSite,
	marks: Record<string, { date: string | null; note?: string }>,
) {
	const standouts: Record<string, { date: string | null; note: string }> = {};
	for (const [id, mark] of Object.entries(marks))
		standouts[id] = { date: mark.date, note: mark.note ?? "" };
	site.owner = ownerState({ standouts: standouts });
}

const selectedView = () => {
	const found = document.getElementById("selected-view");
	if (found === null) throw new Error("no Selected view");
	return found;
};
const feedView = () => {
	const found = document.getElementById("digests");
	if (found === null) throw new Error("no Feed");
	return found;
};
const labels = () =>
	[...selectedView().querySelectorAll(".label")].map(
		(label) =>
			`${label.firstChild?.textContent} ${label.querySelector(".label__n")?.textContent}`,
	);
const pickedLabels = () =>
	[...selectedView().querySelectorAll(".label")]
		.filter((label) => label.getAttribute("aria-pressed") === "true")
		.map((label) => label.firstChild?.textContent);
const label = (name: string) => {
	const found = [
		...selectedView().querySelectorAll<HTMLElement>(".label"),
	].find((one) => one.firstChild?.textContent === name);
	if (found === undefined) throw new Error(`no label ${name}`);
	return found;
};
const listedTitles = () =>
	[...selectedView().querySelectorAll(".standout__title")].map(
		(title) => title.textContent,
	);

test("The public page opens on Selected and the owner's on Papers; #feed opens Papers", async () => {
	expect(openingView("", false)).toBe("selected");
	expect(openingView("", true)).toBe("papers");
	expect(openingView("#feed", false)).toBe("papers");
	expect(openingView("#news", false)).toBe("news");

	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1")] },
	]);
	await openPage(site);
	expect(selectedView().hidden).toBe(false);
	expect(feedView().hidden).toBe(true);
	releasePage();

	ownerMarks(site, {});
	await openPage(site, { owner: true });
	expect(feedView().hidden).toBe(false);
	expect(selectedView().hidden).toBe(true);
});

test("A link to #papers, #news or #selected opens that view on either page", async () => {
	expect(openingView("#papers", false)).toBe("papers");
	expect(openingView("#selected", true)).toBe("selected");

	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1")] },
	]);
	await openPage(site, { hash: "#feed" });
	expect(feedView().hidden).toBe(false);
	expect(selectedView().hidden).toBe(true);
	location.hash = "#selected";
	await settle();
	expect(selectedView().hidden).toBe(false);
	expect(feedView().hidden).toBe(true);
	releasePage();

	ownerMarks(site, {});
	await openPage(site, { owner: true, hash: "#selected" });
	expect(selectedView().hidden).toBe(false);
	location.hash = "#news";
	await settle();
	expect(feedView().hidden).toBe(false);
	expect(selectedView().hidden).toBe(true);
});

// Four marked papers, one topicless
const alignmentA = aboutTopic(
	paperEntry("2609.00001", "Alignment A"),
	"Alignment",
);
const alignmentB = aboutTopic(
	paperEntry("2609.00002", "Alignment B"),
	"Alignment",
);
const interpretability = aboutTopic(
	paperEntry("2609.00003", "Interpretability C"),
	"Interpretability",
);
const untopiced = paperEntry("2609.00004", "Untopiced D");

async function publicPageWithMarks() {
	const site = siteOf([
		{
			date: TODAY,
			entries: [alignmentA, alignmentB, interpretability, untopiced],
		},
	]);
	publicMarks(site, [
		{ entry: alignmentA, date: "2026-09-20" },
		{ entry: alignmentB, date: "2026-09-25" },
		{ entry: interpretability, date: "2026-09-26" },
		{ entry: untopiced, date: "2026-09-22" },
	]);
	await openPage(site);
	await settle();
	return site;
}

test("Selected has one label per main OpenAlex topic of the marked papers, with its count", async () => {
	await publicPageWithMarks();
	expect(labels()).toEqual([
		"Alignment 2",
		"Interpretability 1",
		"No topic yet 1",
	]);
});

test("Selected opens under Filter by topic with no topic picked, listing every marked paper, newest mark first", async () => {
	await publicPageWithMarks();
	const group = selectedView().querySelector("[role='group']");
	const heading = document.getElementById(
		group?.getAttribute("aria-labelledby") ?? "",
	);
	expect(heading?.textContent).toBe("Filter by topic");
	expect(pickedLabels()).toEqual([]);
	expect(listedTitles()).toEqual([
		"Interpretability C",
		"Alignment B",
		"Untopiced D",
		"Alignment A",
	]);
});

test("Picking a topic lists only its marked papers, newest mark first, and moves the pick from any other topic", async () => {
	await publicPageWithMarks();
	label("Alignment").click();
	expect(pickedLabels()).toEqual(["Alignment"]);
	expect(listedTitles()).toEqual(["Alignment B", "Alignment A"]);
	label("Interpretability").click();
	expect(pickedLabels()).toEqual(["Interpretability"]);
	expect(listedTitles()).toEqual(["Interpretability C"]);
});

test("Picking the picked topic again lists every marked paper", async () => {
	await publicPageWithMarks();
	label("Alignment").click();
	label("Alignment").click();
	expect(pickedLabels()).toEqual([]);
	expect(listedTitles()).toHaveLength(4);
});

test("When the picked topic's last paper is unmarked, Selected lists every marked paper with no topic picked", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [alignmentA, interpretability] },
	]);
	ownerMarks(site, {
		[alignmentA.id]: { date: "2026-09-20" },
		[interpretability.id]: { date: "2026-09-26" },
	});
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	label("Interpretability").click();
	expect(listedTitles()).toEqual(["Interpretability C"]);
	location.hash = "#feed";
	await settle();
	const mark = document
		.getElementById(interpretability.id)
		?.querySelector<HTMLButtonElement>("button[aria-label='Select']");
	if (mark === undefined || mark === null) throw new Error("no mark button");
	mark.click();
	await settle();
	location.hash = "#selected";
	await settle();
	expect(pickedLabels()).toEqual([]);
	expect(listedTitles()).toEqual(["Alignment A"]);
});

test("A marked paper with no OpenAlex topic yet is under No topic yet", async () => {
	const withEmptyTopics = {
		...paperEntry("2609.00005", "Empty topics E"),
		openalex: { topics: [], keywords: [] },
	};
	const site = siteOf([{ date: TODAY, entries: [untopiced, withEmptyTopics] }]);
	publicMarks(site, [
		{ entry: untopiced, date: "2026-09-22" },
		{ entry: withEmptyTopics, date: "2026-09-21" },
	]);
	await openPage(site);
	await settle();
	expect(labels()).toEqual(["No topic yet 2"]);
	expect(listedTitles()).toEqual(["Untopiced D", "Empty topics E"]);
});

test("A marked paper's abstract shows its first 5 lines", async () => {
	const abstract = Array.from(
		{ length: 40 },
		(_, i) => `sentence ${i + 1}.`,
	).join(" ");
	const paper = { ...paperEntry("2609.00006", "Long F"), abstract: abstract };
	const site = siteOf([{ date: TODAY, entries: [paper] }]);
	publicMarks(site, [{ entry: paper, date: "2026-09-22" }]);
	await openPage(site);
	await settle();
	// Stylesheet shows 5 lines
	const shown = selectedView().querySelector(".standout__abstract");
	expect(shown?.textContent).toBe(abstract);
	const css = readFileSync(
		resolve(process.cwd(), "site/style/selected.css"),
		"utf8",
	);
	expect(css).toMatch(/\.standout__abstract\s*\{[^}]*line-clamp:\s*5;/);
});

test("The owner's Selected has a note box under each paper and no mark button", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA, alignmentB] }]);
	ownerMarks(site, {
		[alignmentA.id]: { date: "2026-09-20", note: "Changed my mind" },
		[alignmentB.id]: { date: "2026-09-25" },
	});
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	const boxes =
		selectedView().querySelectorAll<HTMLTextAreaElement>("textarea");
	expect([...boxes].map((box) => box.value)).toEqual(["", "Changed my mind"]);
	expect(
		selectedView().querySelector("button[aria-label='Select']"),
	).toBeNull();
});

test("The public Selected shows a note, and no note box", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA, alignmentB] }]);
	publicMarks(site, [
		{ entry: alignmentA, date: "2026-09-20", note: "Changed my mind" },
		{ entry: alignmentB, date: "2026-09-25" },
	]);
	await openPage(site);
	await settle();
	expect(listedTitles()).toEqual(["Alignment B", "Alignment A"]);
	expect(selectedView().querySelector("textarea")).toBeNull();
	expect(
		[...selectedView().querySelectorAll(".standout__text")].map(
			(note) => note.textContent,
		),
	).toEqual(["Changed my mind"]);
	expect(selectedView().querySelectorAll(".note")).toHaveLength(1);
});

test("security: a note shows as plain text and never as HTML", async () => {
	const note =
		'<img src=x onerror="window.pwned = 1"><script>window.pwned = 2</script><b>bold</b>';
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	publicMarks(site, [{ entry: alignmentA, date: "2026-09-20", note: note }]);
	await openPage(site);
	await settle();
	const shown = selectedView().querySelector(".standout__text");
	expect(shown?.textContent).toBe(note);
	expect(selectedView().querySelector("img, script, b")).toBeNull();
	releasePage();

	ownerMarks(site, { [alignmentA.id]: { date: "2026-09-20", note: note } });
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	expect(selectedView().querySelector("textarea")?.value).toBe(note);
	expect(selectedView().querySelector("img, script, b")).toBeNull();
});

const noteBox = (at = 0) => {
	const box =
		selectedView().querySelectorAll<HTMLTextAreaElement>("textarea")[at];
	if (box === undefined) throw new Error("no note box");
	return box;
};
const writeNote = (text: string, at = 0) => {
	const box = noteBox(at);
	box.value = text;
	box.dispatchEvent(new Event("input", { bubbles: true }));
	box.dispatchEvent(new Event("change"));
};
const noteWarnings = () =>
	[...selectedView().querySelectorAll(".note__warning")].map(
		(warning) => warning.textContent,
	);
const retryNote = () => {
	const button = [...selectedView().querySelectorAll("button")].find(
		(each) => each.textContent === "Retry",
	);
	if (button === undefined) throw new Error("no Retry button");
	button.click();
};
const noticeText = () => document.querySelector(".notice")?.textContent ?? "";
const leaving = () => {
	const event = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
};

// A refused note, on Selected
async function refusedNote(...marked: (typeof alignmentA)[]) {
	const site = siteOf([{ date: TODAY, entries: marked }]);
	ownerMarks(
		site,
		Object.fromEntries(
			marked.map((entry) => [entry.id, { date: "2026-09-20", note: "Old" }]),
		),
	);
	site.statuses["api/owner/standouts"] = 500;
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	writeNote("New");
	await vi.waitFor(() => expect(noteWarnings()).toHaveLength(1));
	return site;
}

test("A mark the Worker refuses is undone and the page says it wasn't saved", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, {});
	site.statuses["api/owner/standouts"] = 500;
	await openPage(site, { owner: true });
	const mark = feedView().querySelector<HTMLButtonElement>(
		"button[aria-label='Select']",
	);
	if (mark === null) throw new Error("no mark button");
	mark.click();
	expect(mark.getAttribute("aria-pressed")).toBe("true");
	await settle();
	expect(mark.getAttribute("aria-pressed")).toBe("false");
	expect(noticeText()).toContain("Not saved: couldn't reach the site");
});

test("A note that couldn't be saved stays in its box, with Not saved and Retry, and Retry saves it", async () => {
	const site = await refusedNote(alignmentA);
	expect(noteBox().value).toBe("New");
	expect(noteWarnings()).toEqual(["Not saved: couldn't reach the site"]);
	expect(noticeText()).toContain("Not saved: couldn't reach the site");

	delete site.statuses["api/owner/standouts"];
	retryNote();
	await vi.waitFor(() => expect(noteWarnings()).toEqual([]));
	expect(site.posts.at(-1)?.body).toEqual({ id: alignmentA.id, note: "New" });
	expect(noteBox().value).toBe("New");
	expect(noticeText()).toBe("");
});

test("an unsaved note survives a redraw of Selected and a state refresh", async () => {
	const site = await refusedNote(alignmentA, alignmentB);
	const stateRequests = () =>
		site.requested.filter((path) => path === "api/owner/state").length;
	const before = stateRequests();
	let visibility: DocumentVisibilityState = "hidden";
	vi.spyOn(document, "visibilityState", "get").mockImplementation(
		() => visibility,
	);
	document.dispatchEvent(new Event("visibilitychange"));
	visibility = "visible";
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() => expect(stateRequests()).toBeGreaterThan(before));
	await settle();
	expect(noteBox().value).toBe("New");
	expect(noteWarnings()).toHaveLength(1);
});

test("a redraw of Selected does not save a note still being typed, and leaving the box does", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA, alignmentB] }]);
	ownerMarks(site, {
		[alignmentA.id]: { date: "2026-09-20" },
		[alignmentB.id]: { date: "2026-09-20" },
	});
	site.statuses["api/owner/standouts"] = 500;
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	// Chrome's events on removal, which jsdom lacks
	const redraw = selectedView().replaceChildren.bind(selectedView());
	vi.spyOn(selectedView(), "replaceChildren").mockImplementationOnce(
		(...nodes) => {
			document.activeElement?.dispatchEvent(new Event("change"));
			document.activeElement?.dispatchEvent(new Event("blur"));
			redraw(...nodes);
		},
	);
	writeNote("First");
	noteBox(1).focus();
	noteBox(1).value = "Half a sentence";
	noteBox(1).dispatchEvent(new Event("input", { bubbles: true }));
	await vi.waitFor(() => expect(noteWarnings()).toHaveLength(1));
	expect(site.posts).toHaveLength(1);
	expect(noteBox(1).value).toBe("Half a sentence");

	noteBox(1).blur();
	await vi.waitFor(() => expect(site.posts).toHaveLength(2));
	expect(site.posts[1]?.body).toMatchObject({ note: "Half a sentence" });
});

test("saving one note leaves the notice while another note is unsaved", async () => {
	const site = await refusedNote(alignmentA, alignmentB);
	writeNote("Other", 1);
	await vi.waitFor(() => expect(noteWarnings()).toHaveLength(2));
	delete site.statuses["api/owner/standouts"];
	retryNote();
	await vi.waitFor(() => expect(noteWarnings()).toHaveLength(1));
	expect(noticeText()).toContain("Not saved");
	expect(leaving()).toBe(true);
});

test("an unsaved note survives a refused unmark and marking the paper again", async () => {
	const site = await refusedNote(alignmentA);
	const mark = document
		.getElementById(alignmentA.id)
		?.querySelector<HTMLButtonElement>("button[aria-label='Select']");
	if (!mark) throw new Error("no mark button");
	const posted = site.posts.length;
	mark.click();
	await vi.waitFor(() => expect(site.posts.length).toBeGreaterThan(posted));
	await vi.waitFor(() =>
		expect(mark.getAttribute("aria-pressed")).toBe("true"),
	);
	expect(noteBox().value).toBe("New");
	expect(noteWarnings()).toHaveLength(1);
});

test("unmarking a paper whose note is unsaved leaves nothing unsaved, and marking it again brings the note back", async () => {
	const site = await refusedNote(alignmentA);
	const mark = document
		.getElementById(alignmentA.id)
		?.querySelector<HTMLButtonElement>("button[aria-label='Select']");
	if (!mark) throw new Error("no mark button");
	delete site.statuses["api/owner/standouts"];
	mark.click();
	await vi.waitFor(() => expect(leaving()).toBe(false));
	ownerMarks(site, { [alignmentA.id]: { date: null, note: "Old" } });
	document.dispatchEvent(new Event("visibilitychange"));
	await settle();
	mark.click();
	await vi.waitFor(() => expect(noteWarnings()).toHaveLength(1));
	expect(noteBox().value).toBe("New");
	expect(leaving()).toBe(true);
});

test("a note written while the paper is marked again replaces the one set aside", async () => {
	const site = await refusedNote(alignmentA);
	const mark = document
		.getElementById(alignmentA.id)
		?.querySelector<HTMLButtonElement>("button[aria-label='Select']");
	if (!mark) throw new Error("no mark button");
	delete site.statuses["api/owner/standouts"];
	mark.click();
	await vi.waitFor(() => expect(leaving()).toBe(false));
	let answer = () => {};
	site.holds["api/owner/standouts"] = new Promise<void>((done) => {
		answer = done;
	});
	mark.click();
	writeNote("Newer");
	answer();
	await vi.waitFor(() =>
		expect(site.posts.at(-1)?.body).toEqual({
			id: alignmentA.id,
			note: "Newer",
		}),
	);
	await settle();
	mark.click();
	await settle();
	mark.click();
	await settle();
	expect(noteBox().value).toBe("Newer");
	expect(noteWarnings()).toEqual([]);
	expect(leaving()).toBe(false);
});

test("a note refused because the sign-in ended offers Reload on its card", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, { [alignmentA.id]: { date: "2026-09-20" } });
	site.statuses["api/owner/standouts"] = 403;
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	writeNote("New");
	await vi.waitFor(() =>
		expect(noteWarnings()).toEqual(["Not saved: your sign-in ended"]),
	);
	const onCard = [...selectedView().querySelectorAll(".note button")].map(
		(one) => one.textContent,
	);
	expect(onCard).toEqual(["Retry", "Reload"]);
});

test("leaving asks while a note is unsaved, and not once it is saved", async () => {
	const site = await refusedNote(alignmentA);
	expect(leaving()).toBe(true);
	delete site.statuses["api/owner/standouts"];
	retryNote();
	await vi.waitFor(() => expect(leaving()).toBe(false));
});

test("leaving asks while a note is half typed, and not once it is typed back", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, { [alignmentA.id]: { date: "2026-09-20", note: "Old" } });
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	const type = (text: string) => {
		noteBox().value = text;
		noteBox().dispatchEvent(new Event("input", { bubbles: true }));
	};
	expect(leaving()).toBe(false);
	type("Old, and more");
	expect(leaving()).toBe(true);
	type("Old");
	expect(leaving()).toBe(false);
});

test("A marked paper in the public Feed carries Selected, linking to Selected", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA, alignmentB] }]);
	publicMarks(site, [{ entry: alignmentA, date: "2026-09-20" }]);
	await openPage(site, { hash: "#feed" });
	const mark = (id: string) =>
		document
			.getElementById(id)
			?.querySelector<HTMLAnchorElement>(".entry__kicker a");
	expect(mark(alignmentA.id)?.textContent).toBe("Selected");
	expect(mark(alignmentA.id)?.getAttribute("href")).toBe("#selected");
	expect(mark(alignmentB.id)).toBeNull();
});

test("The owner's Selected gets a marked paper of an older month without loading that month", async () => {
	const old = aboutTopic(
		paperEntry("2607.00001", "Old July paper"),
		"Alignment",
	);
	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1")] },
		...BETWEEN,
		{ date: "2026-07-10", entries: [old] },
	]);
	ownerMarks(site, { [old.id]: { date: "2026-09-01", note: "From July" } });
	await openPage(site, { owner: true });
	location.hash = "#selected";
	await settle();
	expect(site.requested).toContain("api/owner/selected");
	expect(site.requested).not.toContain("data/months/2026-07.json");
	expect(listedTitles()).toEqual(["Old July paper"]);
	expect(selectedView().querySelector("textarea")?.value).toBe("From July");
});

test("A paper marked again shows the note it kept", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, { [alignmentA.id]: { date: null, note: "Kept" } });
	await openPage(site, { owner: true });
	const mark = feedView().querySelector<HTMLButtonElement>(
		"button[aria-label='Select']",
	);
	if (mark === null) throw new Error("no mark button");
	expect(mark.getAttribute("aria-pressed")).toBe("false");
	mark.click();
	await settle();
	expect(site.posts.map((post) => post.body)).toEqual([
		{ id: alignmentA.id, marked: true, date: TODAY },
	]);
	location.hash = "#selected";
	await settle();
	expect(selectedView().querySelector("textarea")?.value).toBe("Kept");
});

test("Selected hides the search bar, heatmap and phone bar, and Logs hides the search bar and phone bar but keeps the heatmap", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1")] },
	]);
	ownerMarks(site, {});
	await openPage(site, { owner: true });
	const page = document.getElementById("page");
	expect(page?.querySelector(".search")).not.toBeNull();
	expect(page?.classList.contains("page--selected")).toBe(false);
	expect(page?.classList.contains("page--logs")).toBe(false);

	location.hash = "#selected";
	await settle();
	expect(page?.classList.contains("page--selected")).toBe(true);
	expect(page?.classList.contains("page--logs")).toBe(false);

	location.hash = "#logs";
	await settle();
	expect(page?.classList.contains("page--logs")).toBe(true);
	expect(page?.classList.contains("page--selected")).toBe(false);

	const css = readFileSync(
		resolve(process.cwd(), "site/style/selected.css"),
		"utf8",
	).replace(/\/\*[\s\S]*?\*\//g, "");
	const hidden = new Set(
		[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
			.filter((match) =>
				/(?:^|;)\s*display:\s*none\s*(?:;|$)/.test(match[2] ?? ""),
			)
			.flatMap((match) => (match[1] ?? "").split(",").map((s) => s.trim())),
	);
	for (const selector of [
		".page--selected .heatmap",
		".page--selected .search",
		".page--selected .phone-bar",
		".page--logs .search",
		".page--logs .phone-bar",
	]) {
		expect(hidden).toContain(selector);
	}
	expect(hidden).not.toContain(".page--logs .heatmap");
});

test("an unsaved Selected note stays in its box when the page refreshes its state on tab return", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA, alignmentB] }]);
	ownerMarks(site, {
		[alignmentA.id]: { date: "2026-09-20", note: "Saved note" },
		[alignmentB.id]: { date: "2026-09-25" },
	});
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	const firstBox = () =>
		selectedView().querySelectorAll<HTMLTextAreaElement>("textarea")[0];
	const initial = firstBox();
	if (initial === undefined) throw new Error("no note box");
	initial.focus();
	initial.value = "Half-written thought";
	initial.setSelectionRange(5, 5);
	initial.dispatchEvent(new Event("input", { bubbles: true }));
	expect(site.posts).toEqual([]);

	const stateRequestsBefore = site.requested.filter(
		(path) => path === "api/owner/state",
	).length;
	let visibility: DocumentVisibilityState = "hidden";
	vi.spyOn(document, "visibilityState", "get").mockImplementation(
		() => visibility,
	);
	document.dispatchEvent(new Event("visibilitychange"));
	visibility = "visible";
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() =>
		expect(
			site.requested.filter((path) => path === "api/owner/state").length,
		).toBeGreaterThan(stateRequestsBefore),
	);
	await settle();

	const afterRefresh = firstBox();
	expect(afterRefresh?.value).toBe("Half-written thought");
	expect(document.activeElement).toBe(afterRefresh);
	expect([afterRefresh?.selectionStart, afterRefresh?.selectionEnd]).toEqual([
		5, 5,
	]);
	expect(site.posts).toEqual([]);

	afterRefresh?.dispatchEvent(new Event("change", { bubbles: true }));
	await settle();
	expect(site.posts).toEqual([
		{
			path: "api/owner/standouts",
			body: { id: alignmentB.id, note: "Half-written thought" },
		},
	]);
});

const reportEntry = newsEntry("r", "A report", { type: "report" });
const articleEntry = newsEntry("a", "An article", { type: "article" });
const newsItem = newsEntry("n", "A news item");

test("A link to a news item opens News on that item, and a link to a paper opens Papers", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1"), newsItem] },
	]);
	await openPage(site, { hash: `#${newsItem.id}` });
	expect(feedView().hidden).toBe(false);
	expect(shownTitles()).toEqual(["A news item"]);

	location.hash = "#arxiv:2609.00001";
	await settle();
	expect(shownTitles()).toEqual(["P1"]);
});

test("Papers holds only papers; News holds reports, news items and articles", async () => {
	const site = siteOf([
		{
			date: TODAY,
			entries: [
				paperEntry("2609.00001", "P1"),
				reportEntry,
				newsItem,
				articleEntry,
			],
		},
	]);
	await openPage(site, { hash: "#papers" });
	expect(shownTitles()).toEqual(["P1"]);
	expect(contentsTitles()).toEqual(["P1"]);

	location.hash = "#news";
	await settle();
	expect(shownTitles()).toEqual(["A report", "A news item", "An article"]);
	expect(contentsTitles()).toEqual(["A report", "A news item", "An article"]);
});

const newsLines = () =>
	[...document.querySelectorAll<HTMLAnchorElement>("main .day-news")].filter(
		(line) => line.closest("[hidden], details:not([open])") === null,
	);

test("In Papers, a day's papers end with a line that counts the day's news, and News has no such line", async () => {
	const site = siteOf([
		{
			date: TODAY,
			entries: [newsItem, paperEntry("2609.00001", "P1"), articleEntry],
		},
	]);
	await openPage(site, { hash: "#papers" });
	expect(newsLines().map((line) => line.firstChild?.textContent)).toEqual([
		"2 news items this day",
	]);
	expect(newsLines()[0]).toBe(
		document.querySelector("main section.day")?.lastElementChild,
	);

	location.hash = "#news";
	await settle();
	expect(newsLines()).toEqual([]);

	location.hash = "#papers";
	await settle();
	expect(newsLines()).toHaveLength(1);
});

test("A day without news has no news line", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1")] },
	]);
	await openPage(site, { hash: "#papers" });
	expect(newsLines()).toEqual([]);
});

test("The news line of a day in an earlier month opens News on that day's first news item", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1"), newsItem] },
		...BETWEEN,
		{
			date: "2026-08-20",
			entries: [
				paperEntry("2608.00001", "Older paper"),
				newsEntry("old", "Older news"),
			],
		},
	]);
	await openPage(site, { hash: "#arxiv:2608.00001" });
	await vi.waitFor(() => expect(shownTitles()).toContain("Older paper"));
	const line = newsLines().at(-1);
	expect(line?.firstChild?.textContent).toBe("1 news item this day");
	expect(line?.hash).toBe("#news:old");
	location.hash = line?.hash ?? "";
	await settle();
	expect(shownTitles()).toContain("Older news");
	expect(shownTitles()).not.toContain("Older paper");
	releasePage();

	// The day is drawn in News
	await openPage(site, { hash: "#news:old" });
	await vi.waitFor(() => expect(shownTitles()).toContain("Older news"));
	expect(newsLines()).toEqual([]);
});

test("Papers, News and Logs show the same papers heatmap and 7-day bar, each feed view has its own Contents, and a day picked on Logs opens in Papers", async () => {
	const site = siteOf([
		{
			date: TODAY,
			entries: [paperEntry("2609.00001", "P1"), newsItem, articleEntry],
		},
		{ date: "2026-09-26", entries: [newsEntry("m", "Only news")] },
		{ date: "2026-09-25", entries: [paperEntry("2609.00002", "Only paper")] },
	]);
	ownerMarks(site, {});
	await openPage(site, { owner: true });
	const squares = (container: string) =>
		["2026-09-27", "2026-09-26", "2026-09-25"].map((date) =>
			document
				.querySelector(`${container} [data-date="${date}"]`)
				?.getAttribute("aria-label"),
		);
	const heat = ["#heatmap", "#heat-strip"];
	for (const container of heat)
		expect(squares(container)).toEqual([
			"Sun 27 Sep · 0 of 1 paper read",
			"Sat 26 Sep · no papers",
			"Fri 25 Sep · 0 of 1 paper read",
		]);
	expect(texts(".contents__count")).toEqual(["· 1 item"]);

	const papersSquares = heat.map(squares);

	location.hash = "#news";
	await settle();
	expect(heat.map(squares)).toEqual(papersSquares);
	expect(texts(".contents__count")).toEqual(["· 2 items"]);

	location.hash = "#logs";
	await settle();
	expect(squares("#heatmap")).toEqual(papersSquares[0]);
	document
		.querySelector<HTMLElement>('#heatmap [data-date="2026-09-25"]')
		?.click();
	await settle();
	expect(location.hash).toBe("#papers");
	expect(
		document.getElementById("page")?.classList.contains("page--logs"),
	).toBe(false);
});

test("A link to a report opens News on that report, whoever published it", async () => {
	const labReport = newsEntry("l", "A lab's report", {
		type: "report",
		url: "https://www.anthropic.com/news/risk-report-updates",
	});
	const site = siteOf([
		{
			date: TODAY,
			entries: [paperEntry("2609.00001", "P1"), reportEntry, labReport],
		},
	]);
	await openPage(site, { hash: `#${reportEntry.id}` });
	expect(shownTitles()).toContain("A report");
	expect(shownTitles()).toContain("A lab's report");
	expect(shownTitles()).not.toContain("P1");
});

const feedHeld = () => {
	let release = () => {};
	const promise = new Promise<void>((done) => {
		release = done;
	});
	return { promise: promise, release: release };
};

test("The public Selected is drawn before the feed's files arrive", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	publicMarks(site, [{ entry: alignmentA, date: "2026-09-25" }]);
	const feed = feedHeld();
	site.holds["data/index.json"] = feed.promise;
	site.holds["data/newest.json"] = feed.promise;
	const opened = openPage(site);
	await vi.waitFor(() => expect(listedTitles()).toEqual([alignmentA.title]));
	expect(selectedView().hidden).toBe(false);
	expect(document.querySelectorAll("#digests article")).toHaveLength(0);
	feed.release();
	await opened;
	expect(listedTitles()).toEqual([alignmentA.title]);
});

test("The owner's Selected, opened by #selected, is drawn before the feed's files arrive", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, { [alignmentA.id]: { date: "2026-09-25", note: "Mine" } });
	const feed = feedHeld();
	site.holds["data/index.json"] = feed.promise;
	site.holds["data/newest.json"] = feed.promise;
	const opened = openPage(site, { owner: true, hash: "#selected" });
	await vi.waitFor(() => expect(listedTitles()).toEqual([alignmentA.title]));
	expect(selectedView().querySelector("textarea")?.value).toBe("Mine");
	feed.release();
	await opened;
});

test("The owner's Selected gets its papers before the rest of the feed is asked for", async () => {
	const older = {
		date: "2026-09-24",
		entries: [paperEntry("2609.24000", "Older")],
	};
	const site = siteOf([
		{ date: TODAY, entries: [alignmentA] },
		...BETWEEN,
		older,
	]);
	ownerMarks(site, { [alignmentA.id]: { date: "2026-09-25", note: "" } });
	const papers = feedHeld();
	site.holds["api/owner/selected"] = papers.promise;
	const opened = openPage(site, { owner: true, hash: "#selected" });
	await vi.waitFor(() =>
		expect(site.requested).toContain("api/owner/selected"),
	);
	await settle();
	const rest = ["data/months/2026-09.json", "data/search.json"];
	expect(site.requested.filter((path) => rest.includes(path))).toEqual([]);
	papers.release();
	await opened;
	expect(site.requested).toEqual(expect.arrayContaining(rest));
});

test("A paper marked on this page is in the owner's Selected at once, asking for nothing again", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, {});
	await openPage(site, { owner: true, hash: "#selected" });
	location.hash = "#papers";
	await settle();
	feedView()
		.querySelector<HTMLButtonElement>("button[aria-label='Select']")
		?.click();
	location.hash = "#selected";
	await settle();
	expect(listedTitles()).toEqual([alignmentA.title]);
	expect(
		site.requested.filter((path) => path === "api/owner/selected"),
	).toHaveLength(1);
});

test("A paper marked on another device shows in Selected once the page reads its state again", async () => {
	const old = paperEntry("2607.00001", "Old July paper");
	const site = siteOf([
		{ date: TODAY, entries: [alignmentA] },
		...BETWEEN,
		{ date: "2026-07-10", entries: [old] },
	]);
	ownerMarks(site, {});
	await openPage(site, { owner: true, hash: "#selected" });
	expect(listedTitles()).toEqual([]);
	ownerMarks(site, { [old.id]: { date: "2026-09-26" } });
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() => expect(listedTitles()).toEqual(["Old July paper"]));
});

test("Selected says No papers selected yet for a list that is empty", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	publicMarks(site, []);
	await openPage(site);
	expect(texts("#selected-view .empty")).toEqual(["No papers selected yet"]);
	expect(texts("#selected-view .status")).toEqual([]);
});

test("When the selected papers couldn't load, Selected says so, and Try again loads them", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	publicMarks(site, [{ entry: alignmentA, date: "2026-09-25" }]);
	site.statuses["data/selected.json"] = 503;
	await openPage(site);
	const failure = ["Couldn't load the selected papers"];
	expect(texts("#selected-view .status")).toEqual(failure);
	expect(texts("#selected-view .empty")).toEqual([]);
	const again = () => {
		const button = selectedView().querySelector("button");
		if (button === null) throw new Error("no Try again button");
		expect(button.textContent).toBe("Try again");
		button.focus();
		button.click();
	};
	again();
	await vi.waitFor(() =>
		expect(texts("#selected-view .status")).toEqual(failure),
	);
	expect(document.activeElement?.textContent).toBe("Try again");
	delete site.statuses["data/selected.json"];
	again();
	await vi.waitFor(() => expect(listedTitles()).toEqual([alignmentA.title]));
	expect(texts("#selected-view .status")).toEqual([]);
});

test("The owner's Selected says it couldn't load when the Worker fails, not that nothing is selected", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, { [alignmentA.id]: { date: "2026-09-25" } });
	site.statuses["api/owner/selected"] = 503;
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	expect(texts("#selected-view .status")).toEqual([
		"Couldn't load the selected papers",
	]);
	expect(texts("#selected-view .empty")).toEqual([]);
});

test("With the reading state not loaded, the owner's Selected shows the papers without note boxes", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA] }]);
	ownerMarks(site, { [alignmentA.id]: { date: "2026-09-25", note: "Mine" } });
	site.statuses["api/owner/state"] = 500;
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	expect(listedTitles()).toEqual([alignmentA.title]);
	expect(selectedView().querySelector("textarea")).toBeNull();
});

test("A mark from another year shows its year", async () => {
	const site = siteOf([{ date: TODAY, entries: [alignmentA, alignmentB] }]);
	publicMarks(site, [
		{ entry: alignmentA, date: "2026-09-05" },
		{ entry: alignmentB, date: "2025-12-30" },
	]);
	await openPage(site);
	expect(texts("#selected-view .standout__date")).toEqual([
		"5 Sep",
		"30 Dec 2025",
	]);
});

test("after a topic is pressed, the focus is on that topic's new button", async () => {
	const site = siteOf([
		{ date: TODAY, entries: [alignmentA, paperEntry("2609.00009", "P9")] },
	]);
	ownerMarks(site, { [alignmentA.id]: { date: TODAY, note: "" } });
	await openPage(site, { owner: true, hash: "#selected" });
	await settle();
	const pressed = label("Alignment");
	pressed.focus();
	pressed.click();
	expect(pressed.isConnected).toBe(false);
	expect(document.activeElement).toBe(label("Alignment"));
});
