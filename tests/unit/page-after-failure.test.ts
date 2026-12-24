// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	type FakeSite,
	openPage,
	paperEntry,
	releasePage,
	siteOf,
} from "./page-site.ts";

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
const QUESTION = "@Claude why?";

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
