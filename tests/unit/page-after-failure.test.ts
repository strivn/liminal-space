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
