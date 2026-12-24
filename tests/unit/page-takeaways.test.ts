// @vitest-environment jsdom
// Reader's zone is Jakarta
process.env.TZ = "Asia/Jakarta";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	type FakeSite,
	openPage,
	paperEntry,
	releasePage,
	siteOf,
	texts,
} from "../support/page-site.ts";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Sunday 23:20 in Jakarta
	vi.setSystemTime(new Date("2026-09-27T16:20:00Z"));
});

afterEach(() => {
	releasePage();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	history.replaceState(null, "", "/");
	document.body.replaceChildren();
});

const ID = "arxiv:2609.00001";

type Saved = {
	id: string;
	text: string;
	question: string | null;
	created: string;
	edited: string | null;
	source: "claude.ai" | "ChatGPT" | "page";
};
const takeaway = (
	id: string,
	text: string,
	created: string,
	extra: Partial<Saved> = {},
): Saved => ({
	id: id,
	text: text,
	question: null,
	created: created,
	edited: null,
	source: "claude.ai",
	...extra,
});

async function ownerWith(takeaways: Record<string, Saved[]> = {}, papers = 1) {
	const entries = Array.from({ length: papers }, (_, i) =>
		paperEntry(`2609.0000${i + 1}`, `Paper ${i + 1}`),
	);
	const site = siteOf([{ date: "2026-09-27", entries: entries }]);
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: takeaways,
	};
	await openPage(site, { owner: true });
	return site;
}

const settle = () => new Promise((done) => setTimeout(done, 0));
const button = (id = ID) => {
	const found = document
		.getElementById(id)
		?.querySelector<HTMLButtonElement>("button.takeaway");
	if (!found) throw new Error(`no Takeaway button on ${id}`);
	return found;
};
const panel = () => {
	const found = document.querySelector<HTMLDialogElement>(".takeaway-panel");
	if (found === null) throw new Error("no takeaway panel");
	return found;
};
const cards = () =>
	[...panel().querySelectorAll(".takeaway-card")].map((card) => ({
		text: card.querySelector(".takeaway-card__text")?.textContent,
		question: card.querySelector(".takeaway-card__question")?.textContent,
		meta: card.querySelector(".takeaway-card__meta")?.textContent,
		warning: card.querySelector(".takeaway-card__warning")?.textContent,
	}));
const labelOf = (box: HTMLTextAreaElement) => box.labels?.[0]?.textContent;
const typed = (label: string, value: string) => {
	const box = [...panel().querySelectorAll("textarea")].find(
		(one) => labelOf(one) === label,
	);
	if (box === undefined) throw new Error(`no ${label} box`);
	box.value = value;
	box.dispatchEvent(new Event("input", { bubbles: true }));
};
const save = () => {
	const found = panel().querySelector<HTMLButtonElement>(
		".comment-editor__save",
	);
	if (found === null) throw new Error("no Save");
	return found;
};
const posts = (site: FakeSite) =>
	site.posts
		.filter((one) => one.path === "api/owner/takeaways")
		.map((one) => one.body as Record<string, unknown>);

test("Takeaway opens a panel of the entry's takeaways, newest first", async () => {
	await ownerWith({
		[ID]: [
			takeaway("a", "Monitorability is fragile", "2026-09-20T10:00:00.000Z"),
			takeaway("b", "CoT can be trained away", "2026-09-26T10:00:00.000Z"),
		],
	});
	button().click();
	expect(panel().open).toBe(true);
	expect(cards().map((card) => card.text)).toEqual([
		"CoT can be trained away",
		"Monitorability is fragile",
	]);
});

test("a card shows its question, its time and the chat it came from", async () => {
	await ownerWith({
		[ID]: [
			takeaway("a", "Monitorability is fragile", "2026-09-27T16:20:00.000Z", {
				question: "Why might CoT monitoring stop working?",
			}),
		],
	});
	button().click();
	expect(cards()).toEqual([
		{
			text: "Monitorability is fragile",
			question: "Q: Why might CoT monitoring stop working?",
			meta: "27 Sep, 23:20 · claude.ai",
			warning: undefined,
		},
	]);
});

test("the Takeaway button counts the entry's takeaways, and an entry with none shows no count", async () => {
	await ownerWith(
		{
			[ID]: [
				takeaway("a", "One", "2026-09-20T10:00:00.000Z"),
				takeaway("b", "Two", "2026-09-21T10:00:00.000Z"),
			],
		},
		2,
	);
	expect(button().getAttribute("aria-label")).toBe("Takeaway (2)");
	expect(button().querySelector(".takeaway-count")?.textContent).toBe("2");
	expect(button("arxiv:2609.00002").getAttribute("aria-label")).toBe(
		"Takeaway",
	);
	expect(
		button("arxiv:2609.00002").querySelector(".takeaway-count"),
	).toBeNull();
});

test("Takeaway on an entry without takeaways opens an empty takeaway box in focus, with an empty question box under it", async () => {
	await ownerWith();
	button().click();
	const boxes = [...panel().querySelectorAll("textarea")];
	expect(boxes.map((box) => [labelOf(box), box.value])).toEqual([
		["Takeaway", ""],
		["Question (optional)", ""],
	]);
	expect(document.activeElement).toBe(boxes[0]);
});

test('a takeaway added with its question shows a card marked "on the page", raises the count, and is saved without a source', async () => {
	const site = await ownerWith();
	button().click();
	typed("Takeaway", "Monitorability is fragile");
	typed("Question (optional)", "Why might CoT monitoring stop working?");
	save().click();
	await settle();
	expect(cards()).toEqual([
		{
			text: "Monitorability is fragile",
			question: "Q: Why might CoT monitoring stop working?",
			meta: "27 Sep, 23:20 · on the page",
			warning: undefined,
		},
	]);
	expect(button().getAttribute("aria-label")).toBe("Takeaway (1)");
	const [sent] = posts(site);
	expect(sent).toEqual({
		entryId: ID,
		save: {
			id: expect.stringMatching(/^[0-9a-f-]{36}$/),
			text: "Monitorability is fragile",
			question: "Why might CoT monitoring stop working?",
			created: "2026-09-27T16:20:00.000Z",
			edited: null,
		},
	});
});

test("a takeaway can be saved without a question, and its card shows no question line", async () => {
	const site = await ownerWith();
	button().click();
	typed("Takeaway", "Monitorability is fragile");
	save().click();
	await settle();
	expect(cards()[0]?.question).toBeUndefined();
	expect(posts(site)[0]?.save).toMatchObject({ question: null });
});

test("a takeaway of only spaces can't be saved, and Save is disabled until it holds words", async () => {
	const site = await ownerWith();
	button().click();
	typed("Takeaway", "   ");
	typed("Question (optional)", "Why?");
	expect(save().disabled).toBe(true);
	panel()
		.querySelector("form")
		?.dispatchEvent(new Event("submit", { cancelable: true }));
	await settle();
	expect(posts(site)).toEqual([]);
	typed("Takeaway", "Words");
	expect(save().disabled).toBe(false);
});

test("editing a takeaway keeps its creation time and marks it edited, and the change is saved under its entry", async () => {
	const site = await ownerWith({
		[ID]: [
			takeaway("k1", "Monitorability is fragile", "2026-09-27T15:00:00.000Z"),
		],
	});
	button().click();
	panel().querySelector<HTMLButtonElement>(".comment-action")?.click();
	typed("Takeaway", "Monitorability is fragile under training");
	save().click();
	await settle();
	expect(cards()[0]).toMatchObject({
		text: "Monitorability is fragile under training",
		meta: "27 Sep, 22:00 · claude.ai · edited",
	});
	expect(posts(site)).toEqual([
		{
			entryId: ID,
			save: {
				id: "k1",
				text: "Monitorability is fragile under training",
				question: null,
				created: "2026-09-27T15:00:00.000Z",
				edited: "2026-09-27T16:20:00.000Z",
			},
		},
	]);
});

test("deleting a takeaway asks first, keeps it on a no, and removes it and its count on a yes", async () => {
	const site = await ownerWith({
		[ID]: [takeaway("k1", "Kept", "2026-09-27T15:00:00.000Z")],
	});
	button().click();
	const remove = () =>
		[...panel().querySelectorAll<HTMLButtonElement>(".comment-action")].find(
			(one) => one.textContent === "Delete",
		);
	const confirm = vi.fn(() => false);
	window.confirm = confirm;
	remove()?.click();
	expect(confirm).toHaveBeenCalledWith("Delete this takeaway?");
	expect(cards()).toHaveLength(1);
	expect(posts(site)).toEqual([]);
	confirm.mockReturnValue(true);
	remove()?.click();
	await settle();
	expect(cards()).toEqual([]);
	expect(button().getAttribute("aria-label")).toBe("Takeaway");
	expect(posts(site)).toEqual([{ entryId: ID, delete: "k1" }]);
});

test("a takeaway the site doesn't save keeps its text and says so under its card", async () => {
	const site = await ownerWith();
	site.statuses["api/owner/takeaways"] = 500;
	button().click();
	typed("Takeaway", "Monitorability is fragile");
	save().click();
	await settle();
	await settle();
	expect(cards()).toEqual([
		expect.objectContaining({
			text: "Monitorability is fragile",
			warning: "Not saved: couldn't reach the site",
		}),
	]);
});

test("a delete the site refuses puts the card back, with Not deleted under it", async () => {
	const site = await ownerWith({
		[ID]: [takeaway("k1", "Kept", "2026-09-27T15:00:00.000Z")],
	});
	site.statuses["api/owner/takeaways"] = 500;
	button().click();
	window.confirm = () => true;
	[...panel().querySelectorAll<HTMLButtonElement>(".comment-action")]
		.find((one) => one.textContent === "Delete")
		?.click();
	await settle();
	await settle();
	expect(cards()).toEqual([
		expect.objectContaining({
			text: "Kept",
			warning: "Not deleted: couldn't reach the site",
		}),
	]);
	expect(button().getAttribute("aria-label")).toBe("Takeaway (1)");
});

test("an edit the site refuses keeps its new words and its Not saved warning when the page comes back into view", async () => {
	const site = await ownerWith({
		[ID]: [
			takeaway("k1", "Monitorability is fragile", "2026-09-27T15:00:00.000Z"),
		],
	});
	site.statuses["api/owner/takeaways"] = 500;
	button().click();
	panel().querySelector<HTMLButtonElement>(".comment-action")?.click();
	typed("Takeaway", "Monitorability is fragile under training");
	save().click();
	await settle();
	await settle();
	document.dispatchEvent(new Event("visibilitychange"));
	await settle();
	await settle();
	expect(cards()).toEqual([
		expect.objectContaining({
			text: "Monitorability is fragile under training",
			warning: "Not saved: couldn't reach the site",
		}),
	]);
});

test("a takeaway saved in a chat shows, with its count, when the page comes back into view", async () => {
	const site = await ownerWith();
	expect(button().getAttribute("aria-label")).toBe("Takeaway");
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {
			[ID]: [takeaway("k9", "From a chat", "2026-09-27T16:00:00.000Z")],
		},
	};
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() =>
		expect(button().getAttribute("aria-label")).toBe("Takeaway (1)"),
	);
});

test("a state read while a delete is being sent doesn't bring the takeaway back", async () => {
	const kept = takeaway("k1", "Kept", "2026-09-27T15:00:00.000Z");
	const site = await ownerWith({ [ID]: [kept] }, 2);
	let answerDelete = () => {};
	site.holds["api/owner/takeaways"] = new Promise((done) => {
		answerDelete = done;
	});
	window.confirm = () => true;
	button().click();
	[...panel().querySelectorAll<HTMLButtonElement>(".comment-action")]
		.find((one) => one.textContent === "Delete")
		?.click();
	const other = "arxiv:2609.00002";
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {
			[ID]: [kept],
			[other]: [takeaway("k9", "From a chat", "2026-09-27T16:00:00.000Z")],
		},
	};
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() =>
		expect(button(other).getAttribute("aria-label")).toBe("Takeaway (1)"),
	);
	expect(button().getAttribute("aria-label")).toBe("Takeaway");
	expect(cards()).toEqual([]);
	answerDelete();
	await settle();
	expect(button().getAttribute("aria-label")).toBe("Takeaway");
});

test("privacy: a visitor sees no takeaway and no Takeaway button", async () => {
	const site = siteOf([
		{ date: "2026-09-27", entries: [paperEntry("2609.00001", "Paper 1")] },
	]);
	site.owner = {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {
			[ID]: [
				takeaway("a", "Monitorability is fragile", "2026-09-27T16:00:00.000Z"),
			],
		},
	};
	await openPage(site);
	expect(document.querySelector("button.takeaway")).toBeNull();
	expect(
		document.querySelector(".takeaway-panel .comment-panel__body")?.children,
	).toHaveLength(0);
	expect(texts("body").join(" ")).not.toContain("Monitorability is fragile");
	expect(site.requested.filter((path) => path.startsWith("api/"))).toEqual([]);
});

test("the takeaway editor draws typed text in the page text color rather than transparent", async () => {
	await ownerWith();
	button().click();
	expect(
		panel().querySelector("form.comment-editor.takeaway-editor textarea"),
	).not.toBeNull();
	expect(
		panel().querySelector(".takeaway-editor .comment-editor__layer"),
	).toBeNull();

	const css = readFileSync(
		resolve(process.cwd(), "site/style/comments.css"),
		"utf8",
	).replace(/\/\*[\s\S]*?\*\//g, "");
	const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((match) => {
		const color = match[2]?.match(/(?:^|;)\s*color:\s*([^;]+)/)?.[1]?.trim();
		if (color === undefined) return [];
		return (match[1] ?? "")
			.split(",")
			.map((selector) => ({ selector: selector.trim(), color: color }));
	});
	const commentColor = rules.findLast(
		(rule) => rule.selector === ".comment-editor textarea",
	)?.color;
	const takeawayColor = rules.findLast(
		(rule) =>
			rule.selector === ".comment-editor textarea" ||
			rule.selector === ".takeaway-editor textarea",
	)?.color;
	const takeawaySelection = rules.findLast(
		(rule) =>
			rule.selector === ".comment-editor textarea::selection" ||
			rule.selector === ".takeaway-editor textarea::selection",
	)?.color;
	expect(commentColor).toBe("transparent");
	expect(takeawayColor).toBe("var(--text)");
	expect(takeawaySelection).toBe("var(--text)");
});

test("the Takeaway button shows the filled look once its entry has a takeaway, stays a plain button without a pressed state, and loses the look when the last takeaway is deleted", async () => {
	await ownerWith();
	const filled = () => button().classList.contains("rail-button--filled");
	expect(filled()).toBe(false);
	button().click();
	typed("Takeaway", "Monitorability is fragile");
	save().click();
	await settle();
	expect(filled()).toBe(true);
	expect(button().hasAttribute("aria-pressed")).toBe(false);
	window.confirm = () => true;
	[...panel().querySelectorAll<HTMLButtonElement>(".comment-action")]
		.find((one) => one.textContent === "Delete")
		?.click();
	await settle();
	expect(filled()).toBe(false);
});

test('the new takeaway form shows a visible label above each box, "Takeaway" and "Question (optional)", each linked to its box', async () => {
	await ownerWith();
	button().click();
	const form = panel().querySelector("form");
	const order = [...(form?.children || [])]
		.filter((child) => child.matches("label, textarea"))
		.map((child) => child.textContent || child.tagName);
	expect(order).toEqual([
		"Takeaway",
		"TEXTAREA",
		"Question (optional)",
		"TEXTAREA",
	]);
	for (const box of panel().querySelectorAll("textarea")) {
		expect(box.labels).toHaveLength(1);
		expect(box.hasAttribute("aria-label")).toBe(false);
	}
});

const noticeText = () =>
	(document.querySelector(".notice")?.textContent ?? "").trim();
const leaving = () => {
	const event = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
};
const retry = () =>
	[...panel().querySelectorAll<HTMLButtonElement>(".comment-action")].find(
		(one) => one.textContent === "Retry",
	);

test("a takeaway that fails to save says Not saved on the page too, and Retry sends the same words and clears both", async () => {
	const site = await ownerWith();
	site.statuses["api/owner/takeaways"] = 500;
	button().click();
	typed("Takeaway", "Monitorability is fragile");
	save().click();
	await vi.waitFor(() => expect(noticeText()).toContain("Not saved"));
	delete site.statuses["api/owner/takeaways"];
	retry()?.click();
	await vi.waitFor(() => expect(noticeText()).toBe(""));
	expect(retry()).toBeUndefined();
	expect(cards()[0]?.warning).toBeUndefined();
	expect(posts(site)).toHaveLength(2);
	expect(posts(site)[1]).toEqual(posts(site)[0]);
});

test("leaving asks first while a takeaway is half written or unsaved, and not once it is saved", async () => {
	const site = await ownerWith();
	site.statuses["api/owner/takeaways"] = 500;
	button().click();
	expect(leaving()).toBe(false);
	typed("Takeaway", "Monitorability is fragile");
	expect(leaving()).toBe(true);
	save().click();
	expect(leaving()).toBe(true);
	await vi.waitFor(() => expect(retry()).toBeDefined());
	expect(leaving()).toBe(true);
	delete site.statuses["api/owner/takeaways"];
	retry()?.click();
	await vi.waitFor(() => expect(leaving()).toBe(false));
});

test("a takeaway refused because the sign-in ended offers Reload on its card", async () => {
	const site = await ownerWith();
	site.statuses["api/owner/takeaways"] = 403;
	button().click();
	typed("Takeaway", "Monitorability is fragile");
	save().click();
	await vi.waitFor(() =>
		expect(cards()[0]?.warning).toContain("Not saved: your sign-in ended"),
	);
	const onCard = [...panel().querySelectorAll(".comment-action")].map(
		(one) => one.textContent,
	);
	expect(onCard).toContain("Reload");
});
