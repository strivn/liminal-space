import { expect, type Page } from "@playwright/test";
import { daysBefore } from "../../scripts/lib/run-date.ts";
import { Given, nthPaper, pageOf, paperOn, Then, When } from "./world.ts";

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
		const row = page.locator(`#digests details.day[data-date="${oldest}"]`);
		// Older days draw while scrolling
		await expect
			.poll(async () => {
				await page.evaluate(() =>
					window.scrollTo(0, document.documentElement.scrollHeight),
				);
				return row.count();
			})
			.toBe(1);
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
