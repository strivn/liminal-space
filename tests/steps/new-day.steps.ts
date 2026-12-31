import { expect, type Page } from "@playwright/test";
import {
	ensureSite,
	Given,
	nthPaper,
	openPage,
	type Paper,
	Then,
	When,
	type World,
} from "./world.ts";

const HALF_WRITTEN = "The baseline looks";
const DAY_MS = 24 * 60 * 60_000;

const unpublished = new WeakMap<World, Paper[]>();

function ownerPage(world: World): Page {
	const page = world.pages.get("owner");
	if (page === undefined) throw new Error("the owner has no page open");
	return page;
}

const commentBox = (page: Page) =>
	page.getByRole("textbox", { name: "Comment" });

// Leaves the page and comes back
async function comeBackAfter(page: Page, milliseconds: number) {
	await page.clock.setFixedTime(new Date(Date.now() + milliseconds));
	for (const state of ["hidden", "visible"]) {
		await page.evaluate((now) => {
			Object.defineProperty(document, "visibilityState", {
				get: () => now,
				configurable: true,
			});
			document.dispatchEvent(new Event("visibilitychange"));
		}, state);
	}
}

Given(
	"the owner's page has been open since yesterday",
	async ({ world, browser }) => {
		// Its clock moves a day
		world.ownProfile = true;
		unpublished.set(world, world.days.get(world.today) ?? []);
		world.days.delete(world.today);
		await openPage(world, browser, "owner");
	},
);

Given("today's papers were published this morning", async ({ world }) => {
	world.days.set(world.today, unpublished.get(world) ?? []);
	world.siteBuilt = false;
	await ensureSite(world);
});

When(
	"the owner returns to the page while a comment is half written",
	async ({ world }) => {
		const page = ownerPage(world);
		const paper = nthPaper(world, world.yesterday, 1);
		await page
			.locator(`article.entry[id="${paper.id}"]`)
			.getByRole("button", { name: "Comment", exact: true })
			.click();
		await commentBox(page).fill(HALF_WRITTEN);
		await comeBackAfter(page, DAY_MS);
	},
);

Then("the half-written comment is still there", async ({ world }) => {
	const page = ownerPage(world);
	// A load would have started by now
	await page.waitForTimeout(1000);
	await expect(commentBox(page)).toHaveValue(HALF_WRITTEN);
});

When(
	"the owner saves the comment and returns to the page later",
	async ({ world }) => {
		const page = ownerPage(world);
		const saved = page.waitForResponse(
			(response) => response.request().method() === "POST",
		);
		await page.getByRole("button", { name: "Save" }).click();
		await saved;
		await expect(commentBox(page)).toHaveCount(0);
		await comeBackAfter(page, DAY_MS + 60 * 60_000);
	},
);

Then("today's papers show at the top", async ({ world }) => {
	const page = ownerPage(world);
	const newest = page.locator("#digests [data-date]").first();
	await expect(newest).toHaveAttribute("data-date", world.today);
	await expect(newest).toContainText(nthPaper(world, world.today, 1).title);
	await expect
		.poll(() => page.evaluate(() => window.scrollY))
		.toBeLessThanOrEqual(1);
});
