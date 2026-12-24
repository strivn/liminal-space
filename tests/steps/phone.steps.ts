import { expect, type Page } from "@playwright/test";
import { daysBefore } from "../../scripts/lib/run-date.ts";
import { shortDayLabel } from "../../site/page/days.ts";
import {
	Given,
	nthPaper,
	pageOf,
	paperOn,
	Then,
	When,
	type World,
} from "./world.ts";

// Ids apart from today's
const EARLIER_BLOCK = 10;
const OUTSIDE_PAGE = "<!doctype html><title>PDF</title><p>A PDF</p>";

Given(
	"the {int} days before today have {int} papers each",
	({ world }, days: number, count: number) => {
		for (let back = 1; back <= days; back++) {
			const date = daysBefore(world.today, back);
			world.days.set(
				date,
				Array.from({ length: count }, (_, i) =>
					paperOn(date, EARLIER_BLOCK + back, i + 1),
				),
			);
		}
	},
);

function barMenu(page: Page) {
	return page
		.getByRole("navigation", { name: "Contents" })
		.locator("details.contents__box");
}

async function openBarMenu(page: Page) {
	const menu = barMenu(page);
	if ((await menu.getAttribute("open")) === null)
		await menu.locator("summary.contents__summary").click();
	await expect(menu).toHaveAttribute("open", "");
}

async function closeBarMenu(page: Page) {
	const menu = barMenu(page);
	if ((await menu.getAttribute("open")) !== null)
		await menu.locator("summary.contents__summary").click();
	await expect(menu).not.toHaveAttribute("open", "");
}

async function barBottom(page: Page): Promise<number> {
	const bar = await page.locator(".phone-bar").boundingBox();
	if (bar === null) throw new Error("the phone has no bar");
	return bar.y + bar.height;
}

// A finger drags the page
async function dragBy(page: Page, dy: number) {
	await page.evaluate(async (distance) => {
		const frame = () => new Promise((done) => requestAnimationFrame(done));
		window.dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
		window.dispatchEvent(new TouchEvent("touchmove", { bubbles: true }));
		const step = Math.sign(distance) * 20;
		for (let moved = 0; Math.abs(moved) < Math.abs(distance); moved += step) {
			window.scrollBy(0, step);
			await frame();
		}
		window.dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
	}, dy);
}

// A tap outside closes the choices
async function closeChoices(page: Page) {
	const backdrop = page.locator(".search__backdrop");
	if (await backdrop.isVisible())
		await backdrop.click({ position: { x: 8, y: 8 } });
	await expect(page.locator(".search__choices")).toBeHidden();
}

Given("the digests can't load", ({ world }) => {
	world.digestsDown = true;
});

When("the digests can load again", ({ world }) => {
	world.digestsDown = false;
});

When("the owner presses Refresh", async ({ world, browser }) => {
	const page = await pageOf(world, browser, "owner");
	await page.getByRole("button", { name: "Refresh" }).tap();
});

Then("today's papers show", async ({ world, browser }) => {
	const page = await pageOf(world, browser, "owner");
	const today = (world.days.get(world.today) ?? []).map((p) => p.title);
	await expect(
		page.locator("main article.entry:visible .entry__title"),
	).toContainText(today);
});

function viewsNav(page: Page) {
	return page.getByRole("navigation", { name: "Views" });
}

Then(
	"today's papers show, and the row of buttons under today's 1st paper starts with Abstract and Paper",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const today = (world.days.get(world.today) ?? []).map((p) => p.title);
		await expect
			.soft(
				page
					.locator("main article.entry:visible")
					.filter({ hasText: `of ${world.today}` })
					.locator(".entry__title"),
			)
			.toHaveText(today);
		const first = nthPaper(world, world.today, 1);
		const buttons = await page
			.locator(`article.entry[id="${first.id}"] .entry__rail button:visible`)
			.evaluateAll((all) =>
				all
					.map((button) => {
						const box = button.getBoundingClientRect();
						return {
							name: button.getAttribute("aria-label") ?? button.textContent,
							y: Math.round(box.top),
							x: box.left,
						};
					})
					.sort((a, b) => a.y - b.y || a.x - b.x)
					.map((button) => button.name?.trim()),
			);
		expect.soft(buttons.slice(0, 2)).toEqual(["Abstract", "Paper"]);
	},
);

When(
	/^the owner scrolls to today's (\d+)(?:st|nd|rd|th) paper$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(n));
		const entry = page.locator(`article.entry[id="${paper.id}"]`);
		const below = (await barBottom(page)) + 120;
		await entry.evaluate((element, offset) => {
			window.scrollBy(0, element.getBoundingClientRect().top - offset);
		}, below);
		world.paper = paper;
		world.paperTop = (await entry.boundingBox())?.y ?? null;
	},
);

When(
	"opens its PDF, and the page is loaded again on the way back",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const paper = world.paper;
		if (paper === null) throw new Error("no step has named a paper yet");
		await page
			.context()
			.route(/^https:\/\/arxiv\.org\//, (route) =>
				route.fulfill({ contentType: "text/html", body: OUTSIDE_PAGE }),
			);
		const title = page.locator(
			`article.entry[id="${paper.id}"] .entry__title > a`,
		);
		await expect(title).toHaveAttribute("href", /^https:\/\/arxiv\.org\//);
		const pdf = page.context().waitForEvent("page");
		await title.click();
		const opened = await pdf;
		await opened.waitForURL(/arxiv\.org/);
		await opened.close();
		// The app reloads on return
		await page.reload();
		await expect(page.locator("article.entry:visible").first()).toBeVisible();
	},
);

Then(
	/^today's (\d+)(?:st|nd|rd|th) paper is where it was in the window$/,
	async ({ world, browser }, n: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(n));
		const before = world.paperTop;
		if (before === null) throw new Error("no step noted where the paper was");
		const entry = page.locator(`article.entry[id="${paper.id}"]`);
		// Held for 3 seconds
		await page.waitForTimeout(3500);
		const after = (await entry.boundingBox())?.y ?? Number.NaN;
		expect(Math.abs(after - before), "pixels the paper moved").toBeLessThan(4);
	},
);

When("the owner scrolls up a little", async ({ world, browser }) => {
	await dragBy(await pageOf(world, browser, "owner"), -80);
});

When("the owner scrolls down again", async ({ world, browser }) => {
	await dragBy(await pageOf(world, browser, "owner"), 160);
});

Then(
	"Selected, Papers, News and Logs show above the bar with the last 7 days",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const nav = viewsNav(page);
		for (const name of ["Selected", "Papers", "News", "Logs"])
			await expect.soft(nav.getByRole("link", { name })).toBeInViewport();
		const views = await nav.boundingBox();
		const bar = await page.locator(".phone-bar").boundingBox();
		expect.soft(views?.y ?? -1, "the views' top").toBeCloseTo(0, 0);
		expect
			.soft(bar?.y ?? -1, "the bar's top")
			.toBeCloseTo((views?.y ?? 0) + (views?.height ?? 0), 0);
	},
);

Then(
	"only the bar with the last 7 days is at the top of the window",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		await expect.soft(page.locator(".phone-bar__strip")).toBeVisible();
		await expect
			.poll(async () => (await page.locator(".phone-bar").boundingBox())?.y)
			.toBeCloseTo(0, 0);
		await expect.soft(viewsNav(page)).not.toBeInViewport();
	},
);

When(
	/^the owner opens the bar's menu and picks "(.*)" in Search$/,
	async ({ world, browser }, word: string) => {
		const page = await pageOf(world, browser, "owner");
		await openBarMenu(page);
		const search = barMenu(page).locator("#search");
		await search.locator('[data-blank="read"]').click();
		await page
			.locator(".search__choices")
			.getByRole("radio", { name: word, exact: true })
			.click();
		await closeChoices(page);
	},
);

Then(
	/^Papers shows those (\d+) papers only$/,
	async ({ world, browser }, count: string) => {
		const page = await pageOf(world, browser, "owner");
		const read = new Set(world.pendingReads.map((change) => change.id));
		const wanted = (world.days.get(world.today) ?? [])
			.filter((paper) => read.has(paper.id))
			.map((paper) => paper.title);
		expect(wanted, "the papers marked read").toHaveLength(Number(count));
		await expect(
			page.locator("main article.entry:visible .entry__title"),
		).toHaveText(wanted);
	},
);

When(
	/^the owner picks "(.*)" and "(.*)" in the bar's menu and scrolls to the end of Papers$/,
	async ({ world, browser }, time: string, read: string) => {
		const page = await pageOf(world, browser, "owner");
		await openBarMenu(page);
		const search = barMenu(page).locator("#search");
		const choices = page.locator(".search__choices");
		for (const [blank, word] of [
			["time", time],
			["read", read],
		] as const) {
			await search.locator(`[data-blank="${blank}"]`).click();
			await choices.getByRole("radio", { name: word, exact: true }).click();
			await closeChoices(page);
		}
		await closeBarMenu(page);
		const oldest = daysBefore(world.today, world.days.size - 1);
		// Scroll again until all drawn
		await expect
			.poll(() =>
				page.evaluate((date) => {
					window.scrollTo(0, document.documentElement.scrollHeight);
					return document.querySelectorAll(
						`#digests details.day[data-date="${date}"] article.entry`,
					).length;
				}, oldest),
			)
			.toBe(world.days.get(oldest)?.length);
	},
);

Then(
	/^the oldest of the (\d+) days shows, with its (\d+) papers$/,
	async ({ world, browser }, days: string, count: string) => {
		const page = await pageOf(world, browser, "owner");
		expect(world.days.size, "days with papers").toBe(Number(days));
		const oldest = daysBefore(world.today, Number(days) - 1);
		const papers = page.locator(
			`#digests details.day[data-date="${oldest}"] article.entry:visible`,
		);
		await expect.soft(papers).toHaveCount(Number(count));
		await expect.soft(papers.last()).toBeInViewport();
	},
);

// Older month files wait here
type MonthGate = { held: number; arrived: boolean; release: () => void };
const gates = new WeakMap<World, MonthGate>();
// Tap feedback within a second
const AT_ONCE_MS = 1000;
// Drawing every older day
const DRAWN_MS = 60_000;
const TIME_WORDS = ["today", "in the last week", "this month", "any time"];

function gateOf(world: World): MonthGate {
	const gate = gates.get(world);
	if (gate === undefined) throw new Error("no step held the month files");
	return gate;
}

function taggedToRead(world: World): Set<string> {
	return new Set(
		world.pendingTags
			.filter((change) => change.tag === "toRead" && change.on)
			.map((change) => change.id),
	);
}

async function pickInBarMenu(page: Page, word: string) {
	await openBarMenu(page);
	const blank =
		TIME_WORDS.includes(word) || word.startsWith("in ") ? "time" : "read";
	const button = barMenu(page).locator(`#search [data-blank="${blank}"]`);
	if ((await button.getAttribute("aria-expanded")) !== "true")
		await button.click();
	await page
		.locator(`.search__choices .search__word[aria-label="${word}"]`)
		.click();
}

Given("the older months' files are slow to arrive", ({ world, $testInfo }) => {
	// Many days take longer
	$testInfo.setTimeout($testInfo.timeout * 3);
	let release = () => {};
	const arrival = new Promise<void>((done) => {
		release = done;
	});
	const gate: MonthGate = { held: 0, arrived: false, release };
	gates.set(world, gate);
	const newest = `/data/months/${world.today.slice(0, 7)}.`;
	world.contextSetups.push(async (context) => {
		await context.route("**/data/months/**", async (route) => {
			if (!route.request().url().includes(newest) && !gate.arrived) {
				gate.held += 1;
				await arrival;
			}
			await route.fallback();
		});
	});
});

When(
	/^opens the bar's menu and picks "(.*)" in Search$/,
	async ({ world, browser }, word: string) => {
		await pickInBarMenu(await pageOf(world, browser, "owner"), word);
	},
);

Then(
	/^"(.*)" shows picked while the older months are still loading, and Search says it is still looking$/,
	async ({ world, browser }, word: string) => {
		const page = await pageOf(world, browser, "owner");
		const search = barMenu(page).locator("#search");
		await expect(search.locator('[data-blank="time"]')).toHaveText(word, {
			timeout: AT_ONCE_MS,
		});
		await expect(search.locator(".search__looking")).toBeVisible({
			timeout: AT_ONCE_MS,
		});
		const gate = gateOf(world);
		await expect
			.poll(() => gate.held, "month files held back")
			.toBeGreaterThan(0);
		expect(gate.arrived, "the month files arrived").toBe(false);
	},
);

When("the older months have arrived", ({ world }) => {
	const gate = gateOf(world);
	gate.arrived = true;
	gate.release();
});

Then("Search no longer says it is looking", async ({ world, browser }) => {
	const page = await pageOf(world, browser, "owner");
	// Attribute, not visibility
	await expect(
		barMenu(page).locator("#search .search__looking"),
	).toHaveAttribute("hidden", { timeout: DRAWN_MS });
});

When(
	/^the owner picks "(.*)" in the bar's menu$/,
	async ({ world, browser }, word: string) => {
		const page = await pageOf(world, browser, "owner");
		await pickInBarMenu(page, word);
		await closeChoices(page);
		await closeBarMenu(page);
	},
);

Then(
	"Papers shows every paper tagged To read, from the oldest day to today, and nothing else",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const tagged = taggedToRead(world);
		const days = [...world.days.entries()].sort(([a], [b]) =>
			b.localeCompare(a),
		);
		const oldest = days.at(-1)?.[1] ?? [];
		expect(
			oldest.some((paper) => tagged.has(paper.id)),
			"the oldest day holds a tagged paper",
		).toBe(true);
		const wanted = days.flatMap(([, papers]) =>
			papers
				.filter((paper) => tagged.has(paper.id))
				.map((paper) => paper.title),
		);
		await expect(
			page.locator("main article.entry:visible .entry__title"),
		).toHaveText(wanted, { timeout: DRAWN_MS });
	},
);

When(
	/^the owner picks the day (\d+) days ago in the bar's menu$/,
	async ({ world, browser }, back: string) => {
		const page = await pageOf(world, browser, "owner");
		const date = daysBefore(world.today, Number(back));
		await openBarMenu(page);
		await barMenu(page)
			.locator(".contents__day")
			.filter({ hasText: new RegExp(`^${shortDayLabel(date)} ·`) })
			.click();
		world.day = date;
	},
);

Then(
	"that day is at the top of the window, open, showing its papers tagged To read",
	async ({ world, browser }) => {
		const page = await pageOf(world, browser, "owner");
		const date = world.day;
		if (date === null) throw new Error("no step has named a day yet");
		const day = page.locator(`#digests details.day[data-date="${date}"]`);
		// Where scrolling to it lands
		await expect
			.poll(() =>
				day.evaluate((element) => {
					const margin = parseFloat(getComputedStyle(element).scrollMarginTop);
					return Math.abs(element.getBoundingClientRect().top - (margin || 0));
				}),
			)
			.toBeLessThanOrEqual(2);
		await expect.soft(day).toHaveAttribute("open", "");
		const tagged = taggedToRead(world);
		const wanted = (world.days.get(date) ?? [])
			.filter((paper) => tagged.has(paper.id))
			.map((paper) => paper.title);
		expect(wanted, "the day's tagged papers").not.toHaveLength(0);
		await expect
			.soft(day.locator("article.entry:visible .entry__title"))
			.toHaveText(wanted);
	},
);
