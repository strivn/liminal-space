// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	type FakeSite,
	openPage,
	paperEntry,
	releasePage,
	siteOf,
} from "../support/page-site.ts";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Sunday noon in Jakarta
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
	vi.spyOn(window, "confirm").mockReturnValue(true);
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

const ENTRY = "arxiv:2609.00001";
const COMMENTS = "api/owner/comments";
const QUESTION = "@Claude why?";
const settle = () => new Promise((done) => setTimeout(done, 20));

const comment = (id: string, text: string, author = "owner") => ({
	id: id,
	text: text,
	created: "2026-09-27T04:00:00.000Z",
	edited: null,
	author: author,
});
const threadOf = (...comments: ReturnType<typeof comment>[]) => ({
	id: "t1",
	field: null,
	passage: null,
	occurrence: null,
	comments: comments,
});

function ownerSite(...threads: object[]): FakeSite {
	const site = siteOf([
		{ date: "2026-09-27", entries: [paperEntry("2609.00001", "P1")] },
	]);
	site.owner = {
		read: {},
		tags: {},
		comments: threads.length > 0 ? { [ENTRY]: threads } : {},
		feedback: {},
		takeaways: {},
	};
	return site;
}

function siteHolds(site: FakeSite, ...threads: object[]) {
	(site.owner as { comments: unknown }).comments = { [ENTRY]: threads };
}

const column = () =>
	document.querySelector(".entry__comments")?.textContent ?? "";
const button = (name: string, at = 0) => {
	const found = [
		...document.querySelectorAll<HTMLButtonElement>(".entry__comments button"),
	].filter((one) => one.textContent === name)[at];
	if (found === undefined) throw new Error(`no ${name} button`);
	return found;
};

function write(text: string) {
	const box = document.querySelector<HTMLTextAreaElement>(
		".comment-editor textarea",
	);
	if (box === null) throw new Error("no comment box");
	box.value = text;
	box.dispatchEvent(new Event("input"));
	box.closest("form")?.requestSubmit();
}

function newComment(text: string) {
	document
		.querySelector<HTMLButtonElement>('button[aria-label="Comment"]')
		?.click();
	write(text);
}

function reply(text: string) {
	button("Reply").click();
	write(text);
}

async function readAgain() {
	document.dispatchEvent(new Event("visibilitychange"));
	await settle();
}

test("asking Claude with an ended sign-in says so and offers Reload", async () => {
	const site = ownerSite();
	site.statuses["api/owner/ask"] = 403;
	await openPage(site, { owner: true });
	newComment(QUESTION);
	await vi.waitFor(() =>
		expect(column()).toContain("Not asked: your sign-in ended"),
	);
	expect(column()).not.toContain("Claude couldn't answer.");
	button("Reload");
	expect(document.querySelector(".notice")?.textContent).toContain(
		"Not asked: your sign-in ended",
	);
});

test("Claude's saved reply shows beside a comment that wasn't saved", async () => {
	const question = comment("c1", QUESTION);
	const site = ownerSite(threadOf(question));
	await openPage(site, { owner: true });
	site.statuses[COMMENTS] = 500;
	reply("Unsaved aside");
	await vi.waitFor(() => expect(column()).toContain("Not saved"));
	siteHolds(site, threadOf(question, comment("c2", "Because.", "claude")));
	await readAgain();
	expect(column()).toContain("Because.");
	expect(column()).toContain("Unsaved aside");
	expect(column()).toContain("Not saved");
	expect(column()).not.toContain("Claude couldn't answer.");
	button("Retry");
});

test("a reply being deleted stays deleted when the state is read again", async () => {
	const kept = comment("c1", "First");
	const gone = comment("c2", "Second");
	const site = ownerSite(threadOf(kept, gone));
	await openPage(site, { owner: true });
	site.holds[COMMENTS] = new Promise(() => {});
	button("Delete", 1).click();
	await readAgain();
	expect(column()).toContain("First");
	expect(column()).not.toContain("Second");
});

test("a thread being deleted stays deleted when the state is read again", async () => {
	const site = ownerSite(threadOf(comment("c1", "First")));
	await openPage(site, { owner: true });
	site.holds[COMMENTS] = new Promise(() => {});
	button("Delete").click();
	siteHolds(
		site,
		threadOf(comment("c1", "First"), comment("c2", "Late", "claude")),
	);
	await readAgain();
	expect(column()).not.toContain("First");
	expect(column()).not.toContain("Late");
});

test("a comment on its way stays when the state is read again", async () => {
	const site = ownerSite(threadOf(comment("c1", "First")));
	await openPage(site, { owner: true });
	site.holds[COMMENTS] = new Promise(() => {});
	newComment("On its way");
	await readAgain();
	expect(column()).toContain("On its way");
	expect(column()).toContain("First");
});

test.each([
	["no reply follows the question", [comment("c2", "Thanks")], true],
	[
		"a reply follows a later comment",
		[comment("c2", "Thanks"), comment("c3", "Because.", "claude")],
		false,
	],
])("the answer counts as failed only when %s", async (_name, later, failed) => {
	const site = ownerSite(threadOf(comment("c1", QUESTION), ...later));
	await openPage(site, { owner: true });
	expect(column().includes("Claude couldn't answer.")).toBe(failed);
});
