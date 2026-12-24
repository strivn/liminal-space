// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	type FakeSite,
	openPage,
	paperEntry,
	releasePage,
	siteOf,
} from "../support/page-site.ts";

const TODAY = "2026-09-27";
const WRITING = "arxiv:2609.00001";
const ANSWERED = "arxiv:2609.00002";
const REPLY = "It holds for the small models.";

let container: EventTarget;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Sunday noon in Jakarta
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
	container = new EventTarget();
	Object.defineProperty(navigator, "serviceWorker", {
		value: container,
		configurable: true,
	});
});

afterEach(() => {
	releasePage();
	sessionStorage.clear();
	Reflect.deleteProperty(navigator, "serviceWorker");
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	history.replaceState(null, "", "/");
	document.body.replaceChildren();
});

function ownerSite(): FakeSite {
	const site = siteOf([
		{
			date: TODAY,
			entries: [paperEntry("2609.00001", "P1"), paperEntry("2609.00002", "P2")],
		},
	]);
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
	};
	return site;
}

// Claude answers after the page loaded
function answer(site: FakeSite) {
	const comment = (id: string, text: string) => ({
		id: id,
		text: text,
		created: "2026-09-27T04:00:00.000Z",
		edited: null,
	});
	(site.owner as { comments: unknown }).comments = {
		[ANSWERED]: [
			{
				id: "t1",
				field: null,
				passage: null,
				occurrence: null,
				comments: [comment("c1", "Does it hold?"), comment("c2", REPLY)],
			},
		],
	};
}

const ownWorker = () => ({
	scriptURL: new URL("sw.js", location.href).href,
});

function receive(data: unknown, source: unknown = ownWorker()) {
	const event = new MessageEvent("message", { data: data });
	Object.defineProperty(event, "source", { value: source });
	container.dispatchEvent(event);
}

const request = { kind: "open-thread", entryId: ANSWERED };
const panel = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const stateReads = (site: FakeSite) =>
	site.requested.filter((path) => path === "api/owner/state").length;
const settle = () => new Promise((done) => setTimeout(done, 20));

function commentButton(id: string): HTMLButtonElement {
	const found = document
		.getElementById(id)
		?.querySelector<HTMLButtonElement>('button[aria-label="Comment"]');
	if (!found) throw new Error(`no Comment button on ${id}`);
	return found;
}

function commentBox(): HTMLTextAreaElement {
	const box = document.querySelector<HTMLTextAreaElement>(
		".comment-editor textarea",
	);
	if (box === null) throw new Error("no comment box");
	return box;
}

describe("a tapped reply notification", () => {
	test("reads the saved state, shows that paper's thread and keeps the comment being written", async () => {
		const site = ownerSite();
		await openPage(site, { owner: true, narrow: true });
		commentButton(WRITING).click();
		commentBox().value = "Half a thought";
		commentBox().dispatchEvent(new Event("input"));
		answer(site);

		receive(request);

		await vi.waitFor(() => expect(panel()?.textContent).toContain(REPLY));
		expect(stateReads(site)).toBe(2);
		expect(location.pathname).toBe("/liminal-space/owner/");
		expect(location.search).toBe("");
		expect(decodeURIComponent(location.hash)).toBe(`#${ANSWERED}`);
		commentButton(WRITING).click();
		expect(commentBox().value).toBe("Half a thought");
	});

	test("opens the thread again when the same paper is tapped a second time", async () => {
		const site = ownerSite();
		await openPage(site, { owner: true, narrow: true });
		answer(site);
		receive(request);
		await vi.waitFor(() => expect(panel()).not.toBeNull());
		panel()?.close();

		receive(request);

		await vi.waitFor(() => expect(panel()?.textContent).toContain(REPLY));
	});

	test("made while the page is still loading is followed once it is drawn", async () => {
		const site = ownerSite();
		answer(site);
		let release = () => {};
		site.holds["data/index.json"] = new Promise<void>((done) => {
			release = done;
		});
		const opening = openPage(site, { owner: true, narrow: true });
		receive(request);
		release();
		await opening;
		await vi.waitFor(() => expect(panel()?.textContent).toContain(REPLY));
	});

	test.each([
		["from another script", request, { scriptURL: "https://example.com/x.js" }],
		["from no service worker", request, null],
		["of another kind", { kind: "other", entryId: ANSWERED }, undefined],
		["that names no paper", { kind: "open-thread" }, undefined],
		["that names a number", { kind: "open-thread", entryId: 7 }, undefined],
		["that is text", "open-thread", undefined],
	])("security: a message %s is ignored", async (_name, data, source) => {
		const site = ownerSite();
		await openPage(site, { owner: true, narrow: true });
		answer(site);

		receive(data, source);
		await settle();

		expect(stateReads(site)).toBe(1);
		expect(panel()).toBeNull();
		expect(location.hash).toBe("");
	});
});
