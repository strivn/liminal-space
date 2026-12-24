// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	type FakeSite,
	openPage,
	paperEntry,
	releasePage,
	siteOf,
} from "../support/page-site.ts";

const TODAY = "2026-09-27";
const ABSTRACT = "Models decouple compute from storage in practice";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
});

afterEach(() => {
	releasePage();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	history.replaceState(null, "", "/");
	document.body.replaceChildren();
});

const settle = () => new Promise((done) => setTimeout(done, 0));

function siteWithPaper(): FakeSite {
	return siteOf([
		{
			date: TODAY,
			entries: [paperEntry("2609.00001", "P1", { abstract: ABSTRACT })],
		},
	]);
}

function ownerSite(): FakeSite {
	const site = siteWithPaper();
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
		standouts: {},
	};
	site.files["api/owner/logs"] = { logs: [] };
	return site;
}

async function press(
	key: string,
	options: KeyboardEventInit = {},
	on: EventTarget = document.body,
) {
	on.dispatchEvent(
		new KeyboardEvent("keydown", { key: key, bubbles: true, ...options }),
	);
	await settle();
}

function shownBox() {
	const boxes = ["selected-view", "digests", "logs-view"].filter(
		(id) => document.getElementById(id)?.hidden === false,
	);
	return boxes.join();
}
const currentView = () =>
	document.querySelector("#views a[aria-current='page']")?.firstChild
		?.textContent;

test("S, P and N switch views on the public page; L does nothing there", async () => {
	await openPage(siteWithPaper());
	expect(currentView()).toBe("Selected");
	await press("p");
	expect(currentView()).toBe("Papers");
	await press("N");
	expect(currentView()).toBe("News");
	await press("s");
	expect(currentView()).toBe("Selected");
	await press("l");
	expect(currentView()).toBe("Selected");
	expect(shownBox()).toBe("selected-view");
});

test("S, P, N and L switch views on the owner's page", async () => {
	await openPage(ownerSite(), { owner: true });
	expect(currentView()).toBe("Papers");
	await press("n");
	expect(currentView()).toBe("News");
	await press("l");
	expect(currentView()).toBe("Logs");
	expect(shownBox()).toBe("logs-view");
	await press("s");
	expect(currentView()).toBe("Selected");
	await press("p");
	expect(currentView()).toBe("Papers");
});

test("A letter typed in a field, or pressed with Cmd, Ctrl or Alt, switches nothing", async () => {
	await openPage(siteWithPaper());
	const field = document.createElement("input");
	const note = document.createElement("textarea");
	document.body.append(field, note);
	await press("p", {}, field);
	await press("n", {}, note);
	await press("p", { metaKey: true });
	await press("n", { ctrlKey: true });
	await press("p", { altKey: true });
	await press("n", { isComposing: true });
	expect(currentView()).toBe("Selected");
});

function selectInAbstract(words: string) {
	const abstract = document.querySelector(".entry__abstract");
	const text = [...(abstract?.childNodes ?? [])].find(
		(node): node is Text => node instanceof Text && node.data.includes(words),
	);
	if (text === undefined) throw new Error(`the abstract has no "${words}"`);
	const at = text.data.indexOf(words);
	const range = document.createRange();
	range.setStart(text, at);
	range.setEnd(text, at + words.length);
	document.getSelection()?.removeAllRanges();
	document.getSelection()?.addRange(range);
	document.dispatchEvent(new Event("selectionchange"));
}

const box = { top: 10, bottom: 30, left: 20, right: 80 } as DOMRect;
const rects = () => [box] as unknown as DOMRectList;

function stubRects() {
	Range.prototype.getClientRects = rects;
	HTMLElement.prototype.getClientRects = rects;
}

test("H highlights and C opens a comment on the selected passage", async () => {
	stubRects();
	const site = ownerSite();
	await openPage(site, { owner: true });
	selectInAbstract("decouple compute");
	await press("h");
	const marks = [...document.querySelectorAll("mark.comment-mark")];
	expect(marks.map((mark) => mark.textContent).join("")).toBe(
		"decouple compute",
	);
	expect(site.posts.map((post) => post.path)).toEqual(["api/owner/comments"]);

	selectInAbstract("storage");
	const draftBefore = document.querySelectorAll("textarea").length;
	await press("c");
	expect(document.querySelectorAll("textarea").length).toBe(draftBefore + 1);
	expect(document.activeElement?.tagName).toBe("TEXTAREA");
});

test("H and C do nothing when no passage is selected", async () => {
	stubRects();
	const site = ownerSite();
	await openPage(site, { owner: true });
	document.getSelection()?.removeAllRanges();
	document.dispatchEvent(new Event("selectionchange"));
	const pressH = new KeyboardEvent("keydown", {
		key: "h",
		bubbles: true,
		cancelable: true,
	});
	document.body.dispatchEvent(pressH);
	await press("c");
	expect(pressH.defaultPrevented).toBe(false);
	expect(document.querySelector("mark.comment-mark")).toBeNull();
	expect(document.querySelectorAll("textarea")).toHaveLength(0);
	expect(site.posts).toEqual([]);
});

test("Keycaps show only on a page with a mouse, not on a touch screen", async () => {
	await openPage(siteWithPaper());
	expect(
		[...document.querySelectorAll<HTMLElement>("#views a")].map(
			(link) => link.dataset.key,
		),
	).toEqual(["S", "P", "N"]);

	const css = readFileSync(
		resolve(process.cwd(), "site/style/phone.css"),
		"utf8",
	).replace(/\/\*[\s\S]*?\*\//g, "");
	const touch = css.match(
		/@media \(pointer: coarse\)\s*\{\s*[^{}]*\[data-key\]::after[^{}]*\{\s*display:\s*none;?\s*\}\s*\}/,
	);
	expect(touch).not.toBeNull();
});

test("letter shortcuts do nothing while a dialog is open", async () => {
	await openPage(ownerSite(), { owner: true });
	const dialog = document.createElement("dialog");
	document.body.append(dialog);
	const panel = document.createElement("div");
	panel.setAttribute("role", "dialog");
	document.body.append(panel);
	for (const open of [dialog, panel]) {
		dialog.toggleAttribute("open", open === dialog);
		panel.hidden = open !== panel;
		await press("n");
		expect(currentView(), open.tagName).toBe("Papers");
	}
	dialog.removeAttribute("open");
	panel.hidden = true;
	await press("n");
	expect(currentView()).toBe("News");
});

test("the skip link moves the focus to the list and leaves News showing", async () => {
	await openPage(ownerSite(), { owner: true, hash: "#news" });
	const link = document.querySelector<HTMLAnchorElement>(".skip-link");
	link?.focus();
	const click = new MouseEvent("click", { bubbles: true, cancelable: true });
	link?.dispatchEvent(click);
	await settle();
	expect(click.defaultPrevented).toBe(true);
	expect(document.activeElement?.id).toBe("digests");
	expect(currentView()).toBe("News");
});

test("the browser tab's title names the view", async () => {
	await openPage(ownerSite(), { owner: true });
	const titles = [document.title];
	for (const key of ["s", "n", "l"]) {
		await press(key);
		titles.push(document.title);
	}
	expect(titles).toEqual([
		"Papers · Liminal Space",
		"Selected · Liminal Space",
		"News · Liminal Space",
		"Logs · Liminal Space",
	]);
});
