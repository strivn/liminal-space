import { expect, type Locator, type Page } from "@playwright/test";
import { readSiteState } from "../support/owner.ts";
import {
	dateOf,
	FIRST_SENTENCE,
	Given,
	isPhone,
	nthPaper,
	openPage,
	type Paper,
	pageOf,
	SECOND_SENTENCE,
	Then,
	When,
	type World,
} from "./world.ts";

function currentPaper(world: World): Paper {
	if (world.paper === null) {
		throw new Error("no step has named a paper yet");
	}
	return world.paper;
}

export function entryOf(page: Page, paper: Paper): Locator {
	return page.locator(`article.entry[id="${paper.id}"]`);
}

// Side panel or comment column
export function commentPanel(page: Page): Locator {
	return page.locator(
		"dialog[open], .entry__comments:has(.comment-thread, .comment-editor)",
	);
}

async function selectSentence(
	page: Page,
	paper: Paper,
	sentence: string,
): Promise<void> {
	await entryOf(page, paper)
		.locator(".entry__abstract")
		.evaluate((abstract, wanted) => {
			const walker = document.createTreeWalker(abstract, NodeFilter.SHOW_TEXT);
			let node = walker.nextNode();
			while (node !== null && !(node.textContent ?? "").includes(wanted)) {
				node = walker.nextNode();
			}
			if (node === null) throw new Error(`the abstract has no "${wanted}"`);
			const start = (node.textContent ?? "").indexOf(wanted);
			const range = document.createRange();
			range.setStart(node, start);
			range.setEnd(node, start + wanted.length);
			const selection = document.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
		}, sentence);
}

// Formulas count as their TeX
async function selectPassage(
	page: Page,
	paper: Paper,
	passage: string,
): Promise<void> {
	await entryOf(page, paper)
		.locator(".entry__abstract")
		.evaluate((abstract, wanted) => {
			const pieces: { node: Node; start: number; end: number }[] = [];
			let text = "";
			const visit = (parent: Node) => {
				for (const node of parent.childNodes) {
					if (node instanceof Text) {
						pieces.push({
							node,
							start: text.length,
							end: text.length + node.data.length,
						});
						text += node.data;
					} else if (node instanceof Element && node.matches(".katex")) {
						const tex =
							node.querySelector('annotation[encoding="application/x-tex"]')
								?.textContent ?? "";
						const quote = node.closest(".katex-display") ? "$$" : "$";
						const start = text.length;
						text += quote + tex + quote;
						pieces.push({ node, start, end: text.length });
					} else visit(node);
				}
			};
			visit(abstract);
			const from = text.indexOf(wanted);
			if (from === -1)
				throw new Error(`the abstract has no "${wanted}": ${text}`);
			const to = from + wanted.length;
			const first = pieces.find((p) => p.start <= from && from < p.end);
			const last = pieces.find((p) => p.start < to && to <= p.end);
			if (first === undefined || last === undefined)
				throw new Error(`"${wanted}" has no text to select`);
			const range = document.createRange();
			if (first.node instanceof Text)
				range.setStart(first.node, from - first.start);
			else range.setStartBefore(first.node);
			if (last.node instanceof Text) range.setEnd(last.node, to - last.start);
			else range.setEndAfter(last.node);
			const selection = document.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
		}, passage);
}

function answerTo(page: Page, route: string) {
	return page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/owner/${route}`) &&
			response.request().method() === "POST",
	);
}

export async function saveComment(page: Page, text: string): Promise<void> {
	const panel = commentPanel(page);
	const sheet = await isPhone(page);
	await panel.getByRole("textbox", { name: "Comment" }).fill(text);
	const answered = answerTo(page, "comments");
	await panel.getByRole("button", { name: "Save" }).click();
	await answered;
	if (!sheet) {
		await expect(
			panel.locator(".comment__text", { hasText: text }),
		).toBeVisible();
		await page.keyboard.press("Escape");
	}
	await expect(commentPanel(page)).toHaveCount(0);
}

async function selectionButtons(page: Page): Promise<Locator> {
	if (await isPhone(page)) return page.locator(".selection-float--bar");
	return page.locator(".selection-float:not(.selection-float--bar)");
}

export async function openCommentBox(page: Page, paper: Paper): Promise<void> {
	await entryOf(page, paper)
		.getByRole("button", { name: "Comment", exact: true })
		.click();
	await expect(
		commentPanel(page).getByRole("textbox", { name: "Comment" }),
	).toBeVisible();
}

When(
	/^(?:the owner )?marks (today|yesterday)'s (\d+)(?:st|nd|rd|th) paper as read to the (Abstract|Paper)$/,
	async ({ world, browser }, day: string, n: string, depth: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, dateOf(world, day), Number(n));
		const button = entryOf(page, paper).getByRole("button", {
			name: depth,
			exact: true,
		});
		const answered = answerTo(page, "read");
		await button.click();
		await answered;
		world.paper = paper;
	},
);

When(
	/^(?:the owner )?opens yesterday on the heatmap$/,
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const day = page.locator(
			`.heatmap .heatmap__day[data-date="${world.yesterday}"]`,
		);
		await expect(day).toBeAttached();
		// Unfold in a short window
		const fold = page.getByRole("checkbox", { name: "Show heatmap" });
		if (await fold.isVisible()) await fold.check();
		await day.click();
		await expect(
			entryOf(page, nthPaper(world, world.yesterday, 1)),
		).toBeVisible();
	},
);

When("comments {string} on it", async ({ world, browser }, text: string) => {
	const page = await pageOf(world, browser, "owner");
	await openCommentBox(page, currentPaper(world));
	await saveComment(page, text);
});

Given("the site can't save comments", ({ world }) => {
	world.brokenSaves.add("comments");
});

When("the site can save comments again", ({ world }) => {
	world.brokenSaves.delete("comments");
});

When(
	"the owner opens the paper's comments and presses Retry",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		await entryOf(page, currentPaper(world)).locator(".comment-count").click();
		const retry = commentPanel(page).getByRole("button", { name: "Retry" });
		const answered = answerTo(page, "comments");
		await retry.click();
		await answered;
		await expect(retry).toHaveCount(0);
		await page.keyboard.press("Escape");
	},
);

When(
	"highlights the first sentence of its abstract",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const paper = currentPaper(world);
		await selectSentence(page, paper, FIRST_SENTENCE);
		const answered = answerTo(page, "comments");
		await (await selectionButtons(page))
			.getByRole("button", { name: "Highlight" })
			.click();
		await answered;
		await expect(
			entryOf(page, paper).locator(".entry__abstract mark.comment-mark"),
		).toHaveText(FIRST_SENTENCE);
	},
);

When(
	"comments {string} on the second sentence of its abstract",
	async ({ world, browser }, text: string) => {
		const page = await pageOf(world, browser, "owner");
		await selectSentence(page, currentPaper(world), SECOND_SENTENCE);
		await (await selectionButtons(page)).locator(".comment-float").click();
		await saveComment(page, text);
	},
);

Given(
	/^(today|yesterday)'s (\d+)(?:st|nd|rd|th) paper's abstract reads "(.*)"$/,
	({ world }, day: string, n: string, abstract: string) => {
		nthPaper(world, dateOf(world, day), Number(n)).abstract = abstract;
	},
);

When(
	"selects {string} in its abstract and presses {string}",
	async ({ world, browser }, passage: string, key: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = currentPaper(world);
		await selectPassage(page, paper, passage);
		await expect(
			(await selectionButtons(page)).locator(".highlight-float"),
		).toBeVisible();
		if (key === "H") {
			const answered = answerTo(page, "comments");
			await page.keyboard.press("h");
			await answered;
			return;
		}
		await page.keyboard.press(key.toLowerCase());
		await expect(
			commentPanel(page).getByRole("textbox", { name: "Comment" }),
		).toBeFocused();
	},
);

When(
	"types {string}, presses Shift+Enter, types {string} and presses Enter",
	async ({ world, browser }, first: string, second: string) => {
		const page = await pageOf(world, browser, "owner");
		await page.keyboard.type(first);
		await page.keyboard.press("Shift+Enter");
		await page.keyboard.type(second);
		const answered = answerTo(page, "comments");
		await page.keyboard.press("Enter");
		await answered;
		await expect(
			commentPanel(page).locator(".comment__text", { hasText: second }),
		).toBeVisible();
		await page.keyboard.press("Escape");
	},
);

Then(
	"the paper shows the comment {string} and {string} on two lines, quoting {string} with its formula typeset",
	async ({ world, browser }, first: string, second: string, quote: string) => {
		const page = await pageOf(world, browser, "owner");
		await entryOf(page, currentPaper(world)).locator(".comment-count").click();
		const thread = commentPanel(page)
			.locator(".comment-thread")
			.filter({ has: page.locator(".comment__text", { hasText: first }) });
		await expect.soft(thread).toHaveCount(1);
		await expect
			.soft(thread.locator(".comment__text").first())
			.toHaveText(`${first}\n${second}`, { useInnerText: true });
		const shown = thread.locator(".comment-thread__quote");
		const tex = /\$(.+?)\$/.exec(quote)?.[1] ?? "";
		await expect
			.soft(shown.locator('.katex annotation[encoding="application/x-tex"]'))
			.toHaveText(tex);
		await expect.soft(shown).toContainText(quote.slice(0, quote.indexOf("$")));
		await page.keyboard.press("Escape");
	},
);

Then(
	"{string} shows highlighted, its formula included",
	async ({ world, browser }, passage: string) => {
		const page = await pageOf(world, browser, "owner");
		const marked = await entryOf(page, currentPaper(world))
			.locator(".entry__abstract")
			.evaluate((abstract) => {
				const threads = new Map<string, string>();
				for (const mark of abstract.querySelectorAll<HTMLElement>(
					"mark.comment-mark",
				)) {
					const tex = mark.querySelector(
						'.katex annotation[encoding="application/x-tex"]',
					);
					const text = tex ? `$${tex.textContent}$` : (mark.textContent ?? "");
					const id = mark.dataset.thread ?? "";
					threads.set(id, (threads.get(id) ?? "") + text);
				}
				return [...threads.values()];
			});
		expect.soft(marked).toContain(passage);
	},
);

When(
	/^swipes today's (\d+)(?:st|nd|rd|th) paper to the left$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(n));
		const body = entryOf(page, paper).locator(".entry__body");
		const box = await body.boundingBox();
		if (box === null) throw new Error(`${paper.id} shows no text`);
		// Swipe 200px left
		const y = box.y + box.height / 2;
		const right = box.x + box.width - 20;
		const answered = answerTo(page, "read");
		await body.dispatchEvent("pointerdown", finger(right, y));
		await body.dispatchEvent("pointermove", finger(right - 100, y));
		await body.dispatchEvent("pointermove", finger(right - 200, y));
		await body.dispatchEvent("pointerup", finger(right - 200, y));
		await answered;
		world.paper = paper;
	},
);

Given(
	/^today's (\d+)(?:st|nd|rd|th) paper has an abstract longer than the window$/,
	({ world }, n: string) => {
		const paper = nthPaper(world, world.today, Number(n));
		paper.abstract = Array.from({ length: 40 }, () => FIRST_SENTENCE).join(" ");
	},
);

When(
	/^scrolls to the middle of today's (\d+)(?:st|nd|rd|th) paper's abstract$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(n));
		await entryOf(page, paper)
			.locator(".entry__body")
			.evaluate((body) => {
				const box = body.getBoundingClientRect();
				window.scrollBy(0, box.top + box.height / 2 - window.innerHeight / 2);
			});
		await expect(page.locator(".pinned-title")).toHaveText(paper.title);
		world.paper = paper;
	},
);

When(
	/^holds today's (\d+)(?:st|nd|rd|th) paper (\d+) px to the left$/,
	async ({ world, browser }, n: string, distance: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(n));
		const body = entryOf(page, paper).locator(".entry__body");
		const width = await page.evaluate(
			() => document.documentElement.clientWidth,
		);
		const y = await page.evaluate(() => window.innerHeight / 2);
		const right = width - 40;
		await body.dispatchEvent("pointerdown", finger(right, y));
		await body.dispatchEvent("pointermove", finger(right - 20, y));
		await body.dispatchEvent(
			"pointermove",
			finger(right - Number(distance), y),
		);
		// Two frames paint the move
		await page.evaluate(
			() =>
				new Promise((done) =>
					requestAnimationFrame(() => requestAnimationFrame(done)),
				),
		);
	},
);

Then(
	/^the pinned title of today's (\d+)(?:st|nd|rd|th) paper is (\d+) px to the left too$/,
	async ({ world, browser }, n: string, distance: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(n));
		const title = await page.locator(".pinned-title").boundingBox();
		const entry = await entryOf(page, paper).boundingBox();
		expect(title?.x).toBeCloseTo(-Number(distance), 0);
		expect(entry?.x).toBeCloseTo(-Number(distance), 0);
	},
);

Then(
	/^"([^"]+)" shows whole behind the paper$/,
	async ({ world, browser }, name: string) => {
		const page = await pageOf(world, browser, "owner");
		const label = page.locator(".entry__swipe-label");
		await expect(label).toHaveText(name);
		await expect(label).toBeVisible();
		const box = await label.boundingBox();
		const entry = await entryOf(page, currentPaper(world)).boundingBox();
		const width = await page.evaluate(
			() => document.documentElement.clientWidth,
		);
		if (box === null || entry === null) throw new Error("nothing to measure");
		expect(box.x).toBeGreaterThanOrEqual(entry.x + entry.width);
		expect(box.x + box.width).toBeLessThanOrEqual(width);
	},
);

function finger(x: number, y: number) {
	return {
		pointerId: 7,
		pointerType: "touch",
		isPrimary: true,
		clientX: x,
		clientY: y,
		bubbles: true,
	};
}

Then(
	"the comment box is in a sheet at the bottom of the window",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const sheet = commentPanel(page);
		await expect.soft(sheet).toHaveClass(/\bcomment-panel--sheet\b/);
		await expect
			.soft(sheet.getByRole("textbox", { name: "Comment" }))
			.toBeVisible();
		const box = await sheet.boundingBox();
		const height = page.viewportSize()?.height ?? 0;
		expect
			.soft((box?.y ?? 0) + (box?.height ?? 0), "the sheet's bottom")
			.toBeCloseTo(height, 0);
	},
);

Then(
	/^(today|yesterday)'s (\d+)(?:st|nd|rd|th) paper shows read to the (Abstract|Paper)( and OK)?$/,
	async (
		{ world, browser },
		day: string,
		n: string,
		depth: string,
		ok?: string,
	) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, dateOf(world, day), Number(n));
		await expect
			.soft(
				entryOf(page, paper).getByRole("button", { name: depth, exact: true }),
			)
			.toHaveAttribute("aria-pressed", "true");
		if (ok) {
			const stored = await readSiteState(world.cloud);
			expect.soft(stored.feedback[paper.id]?.mark).toBe("ok");
		}
	},
);

async function expectThread(
	page: Page,
	paper: Paper,
	text: string,
	quote: string | null,
): Promise<void> {
	await entryOf(page, paper).locator(".comment-count").click();
	const thread = commentPanel(page)
		.locator(".comment-thread")
		.filter({ has: page.locator(".comment__text", { hasText: text }) });
	await expect.soft(thread).toHaveCount(1);
	if (quote !== null) {
		await expect
			.soft(thread.locator(".comment-thread__quote"))
			.toHaveText(quote);
	}
	await page.keyboard.press("Escape");
}

Then(
	"the paper shows the comment {string}",
	async ({ world, browser }, text: string) => {
		const page = await pageOf(world, browser, "owner");
		await expectThread(page, currentPaper(world), text, null);
	},
);

Then(
	"the paper shows the comment {string} quoting the second sentence of its abstract",
	async ({ world, browser }, text: string) => {
		const page = await pageOf(world, browser, "owner");
		await expectThread(page, currentPaper(world), text, SECOND_SENTENCE);
	},
);

Then(
	"the first sentence of its abstract shows highlighted",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		await expect
			.soft(
				entryOf(page, currentPaper(world))
					.locator(".entry__abstract mark.comment-mark")
					.first(),
			)
			.toHaveText(FIRST_SENTENCE);
	},
);

Then("the public page shows none of it", async ({ world, browser }) => {
	const page = await openPage(world, browser, "visitor");
	const entry = entryOf(page, currentPaper(world));
	await expect.soft(entry).toBeAttached();
	await expect.soft(entry.locator("mark")).toHaveCount(0);
	await expect
		.soft(entry.locator("button[aria-pressed='true']"))
		.toHaveCount(0);
	await expect.soft(entry.locator(".comment-count")).toHaveCount(0);
});

const heightBefore = new WeakMap<World, number>();

When(
	/^the owner scrolls halfway down today's (\d+)(?:st|nd|rd|th) paper$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(n));
		world.paper = paper;
		const height = await entryOf(page, paper).evaluate((entry) => {
			const box = entry.getBoundingClientRect();
			window.scrollTo(0, window.scrollY + box.top + box.height / 2);
			return box.height;
		});
		heightBefore.set(world, height);
	},
);

Then(
	"the comment card is level with the paper's title, and the paper is no taller than its text",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const entry = entryOf(page, currentPaper(world));
		// Measured with title unstuck
		await entry.evaluate(async (node) => {
			const box = node.getBoundingClientRect();
			window.scrollTo(0, window.scrollY + box.top + box.height / 2);
			window.dispatchEvent(new Event("resize"));
			await new Promise(requestAnimationFrame);
			node.scrollIntoView({ block: "center" });
		});
		const card = entry.locator(".entry__comments .comment-thread");
		await expect(card).toHaveCount(1);
		const cardTop = (await card.boundingBox())?.y ?? Number.NaN;
		const titleTop =
			(await entry.locator(".entry__title").boundingBox())?.y ?? Number.NaN;
		expect.soft(Math.abs(cardTop - titleTop)).toBeLessThanOrEqual(1);
		const height = (await entry.boundingBox())?.height ?? Number.NaN;
		expect.soft(height).toBeCloseTo(heightBefore.get(world) ?? 0, 0);
	},
);

When(
	/^the owner opens Takeaways on today's (\d+)(?:st|nd|rd|th) paper$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		await entryOf(page, nthPaper(world, world.today, Number(n)))
			.getByRole("button", { name: /^Takeaway/ })
			.click();
		await expect(page.locator("dialog.takeaway-panel")).toBeVisible();
	},
);

When(
	/^the owner opens Comments on today's (\d+)(?:st|nd|rd|th) paper$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		await openCommentBox(page, nthPaper(world, world.today, Number(n)));
	},
);

When("the owner closes the panel", async ({ world, browser }) => {
	const page = await pageOf(world, browser, "owner");
	await page.keyboard.press("Escape");
	await expect(page.locator("dialog[open]")).toHaveCount(0);
});

Then(
	/^every button beside today's (\d+)(?:st|nd|rd|th) paper shows left of the panel$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		const panel = page.locator("dialog[open]");
		const buttons = entryOf(page, nthPaper(world, world.today, Number(n)))
			.locator(".entry__rail .rail-button")
			.filter({ visible: true });
		await expect(buttons.first()).toBeVisible();
		const edges = async () => {
			const panelLeft = (await panel.boundingBox())?.x ?? 0;
			const rights = await buttons.evaluateAll((all) =>
				all.map((one) => {
					const box = one.getBoundingClientRect();
					return { left: box.left, right: box.right };
				}),
			);
			return rights.every((box) => box.left >= 0 && box.right <= panelLeft);
		};
		await expect.poll(edges).toBe(true);
	},
);
