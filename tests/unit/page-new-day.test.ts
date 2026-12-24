// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	type FakeSite,
	openPage,
	paperEntry,
	releasePage,
	siteOf,
} from "../support/page-site.ts";

const TODAY = "2026-09-27";
const NEXT = "2026-09-28";
const PAPER = "arxiv:2609.00001";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Sunday noon in Jakarta
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
});

afterEach(() => {
	releasePage();
	Reflect.deleteProperty(document, "visibilityState");
	Reflect.deleteProperty(navigator, "serviceWorker");
	sessionStorage.clear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	history.replaceState(null, "", "/");
	document.body.replaceChildren();
});

function ownerSite(comments: Record<string, unknown> = {}): FakeSite {
	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1")] },
	]);
	site.owner = {
		read: {},
		tags: {},
		comments: comments,
		feedback: {},
		takeaways: {},
	};
	return site;
}

// The next morning's papers
function publish(site: FakeSite) {
	const index = site.index as { days: unknown[] };
	index.days.unshift({ date: NEXT, month: "2026-09", entries: [] });
	vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
}

// Keeps what the page reads
function standInLocation() {
	const loads = { reload: vi.fn(), assign: vi.fn() };
	vi.stubGlobal("location", {
		href: location.href,
		pathname: location.pathname,
		search: location.search,
		hash: location.hash,
		replace: () => {},
		...loads,
	});
	return loads;
}

const standInReload = () => standInLocation().reload;

// Sends what the service worker sends
function standInWorker(): (entryId: string) => void {
	const container = new EventTarget();
	Object.defineProperty(navigator, "serviceWorker", {
		value: container,
		configurable: true,
	});
	return (entryId) => {
		const tapped = new MessageEvent("message", {
			data: { kind: "open-thread", entryId },
		});
		const scriptURL = new URL("sw.js", location.href).href;
		Object.defineProperty(tapped, "source", { value: { scriptURL } });
		container.dispatchEvent(tapped);
	};
}

function turn(state: "hidden" | "visible") {
	Object.defineProperty(document, "visibilityState", {
		value: state,
		configurable: true,
	});
	document.dispatchEvent(new Event("visibilitychange"));
}

const settle = () => new Promise((done) => setTimeout(done, 20));

async function leaveAndReturn() {
	turn("hidden");
	turn("visible");
	await settle();
}

function button(name: string): HTMLButtonElement {
	const found = document
		.getElementById(PAPER)
		?.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
	if (!found) throw new Error(`no ${name} button`);
	return found;
}

test("a new day loads on return, but not while a comment box is open", async () => {
	const site = ownerSite();
	await openPage(site, { owner: true });
	const reload = standInReload();
	publish(site);
	button("Comment").click();

	await leaveAndReturn();
	expect(reload).not.toHaveBeenCalled();

	document.querySelector<HTMLButtonElement>(".comment-editor__cancel")?.click();
	expect(document.querySelector(".comment-editor")).toBeNull();
	await leaveAndReturn();
	expect(reload).toHaveBeenCalledOnce();
});

const SAVED_THREAD = {
	id: "t1",
	field: null,
	passage: null,
	occurrence: null,
	comments: [
		{
			id: "c1",
			text: "The baseline holds.",
			created: "2026-09-27T04:00:00.000Z",
			edited: null,
		},
	],
};

test("a panel that only shows saved comments does not hold", async () => {
	const site = ownerSite({ [PAPER]: [SAVED_THREAD] });
	await openPage(site, { owner: true, narrow: true });
	const reload = standInReload();
	publish(site);
	button("Comments: 1").click();
	expect(document.querySelector("dialog[open]")).not.toBeNull();

	await leaveAndReturn();

	expect(reload).toHaveBeenCalledOnce();
});

test("an open takeaway box holds the new day", async () => {
	const site = ownerSite();
	await openPage(site, { owner: true });
	const reload = standInReload();
	publish(site);
	button("Takeaway").click();
	expect(document.querySelector(".takeaway-editor")).not.toBeNull();

	await leaveAndReturn();

	expect(reload).not.toHaveBeenCalled();
});

test("nothing moves while Claude is answering", async () => {
	const site = ownerSite({
		[PAPER]: [
			{
				id: "t1",
				field: null,
				passage: null,
				occurrence: null,
				answering: true,
				comments: [
					{
						id: "c1",
						text: "@Claude does it hold?",
						created: "2026-09-27T04:00:00.000Z",
						edited: null,
					},
				],
			},
		],
	});
	await openPage(site, { owner: true });
	const reload = standInReload();
	publish(site);

	await leaveAndReturn();

	expect(reload).not.toHaveBeenCalled();
});

test("a typed comment in a closed panel holds the new day", async () => {
	const site = ownerSite();
	await openPage(site, { owner: true, narrow: true });
	const reload = standInReload();
	publish(site);
	button("Comment").click();
	const box = document.querySelector<HTMLTextAreaElement>(
		".comment-editor textarea",
	);
	if (box === null) throw new Error("no comment box");
	box.value = "Half a thought";
	box.dispatchEvent(new Event("input"));
	document
		.querySelector<HTMLButtonElement>("dialog[open] .comment-panel__close")
		?.click();
	expect(document.querySelector(".comment-editor")).toBeNull();

	await leaveAndReturn();

	expect(reload).not.toHaveBeenCalled();
});

test("a tapped reply holds the new day until the next return", async () => {
	const tap = standInWorker();
	const site = ownerSite({ [PAPER]: [SAVED_THREAD] });
	await openPage(site, { owner: true });
	const reload = standInReload();
	publish(site);
	turn("hidden");
	tap(PAPER);
	turn("visible");
	await settle();
	expect(reload).not.toHaveBeenCalled();

	await leaveAndReturn();

	expect(reload).toHaveBeenCalledOnce();
});

// Published after the page loaded
const UNKNOWN = "arxiv:2609.00009";

test("a tapped reply on a paper the page lacks loads the reply's address", async () => {
	const tap = standInWorker();
	const site = ownerSite();
	await openPage(site, { owner: true });
	const { reload, assign } = standInLocation();
	publish(site);
	turn("hidden");

	tap(UNKNOWN);
	turn("visible");
	await settle();

	expect(assign).toHaveBeenCalledExactlyOnceWith(
		"?comments=open#arxiv%3A2609.00009",
	);
	expect(reload).not.toHaveBeenCalled();
});

test("while a comment is being written, that reply is only announced", async () => {
	const tap = standInWorker();
	const site = ownerSite();
	await openPage(site, { owner: true });
	const { reload, assign } = standInLocation();
	publish(site);
	button("Comment").click();
	const box = document.querySelector<HTMLTextAreaElement>(
		".comment-editor textarea",
	);
	if (box === null) throw new Error("no comment box");
	box.value = "Half a thought";
	box.dispatchEvent(new Event("input"));

	tap(UNKNOWN);
	await settle();

	expect(assign).not.toHaveBeenCalled();
	expect(document.body.textContent).toContain(
		"Claude replied on a newer paper. Reload to see it.",
	);
	// Redrawn with the saved state
	expect(
		document.querySelector<HTMLTextAreaElement>(".comment-editor textarea")
			?.value,
	).toBe("Half a thought");
	document.querySelector<HTMLButtonElement>(".comment-editor__cancel")?.click();
	await leaveAndReturn();
	expect(reload).toHaveBeenCalledOnce();
});

test("a tapped reply on a paper the page has loads nothing", async () => {
	const tap = standInWorker();
	const site = ownerSite({ [PAPER]: [SAVED_THREAD] });
	await openPage(site, { owner: true });
	const { reload, assign } = standInLocation();

	tap(PAPER);
	await settle();

	expect(assign).not.toHaveBeenCalled();
	expect(reload).not.toHaveBeenCalled();
});

test("a paper still missing at the reply's address isn't loaded again", async () => {
	const tap = standInWorker();
	const site = ownerSite();
	await openPage(site, { owner: true });
	history.replaceState(null, "", `?comments=open#${UNKNOWN}`);
	const { assign } = standInLocation();

	tap(UNKNOWN);
	await settle();

	expect(assign).not.toHaveBeenCalled();
});

test("the public page loads a new day too", async () => {
	const site = ownerSite();
	await openPage(site);
	const reload = standInReload();
	publish(site);

	await leaveAndReturn();

	expect(reload).toHaveBeenCalledOnce();
});
