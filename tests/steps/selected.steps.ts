import fs from "node:fs";
import path from "node:path";
import { expect } from "@playwright/test";
import {
	Given,
	nthPaper,
	OPENALEX_TOPIC,
	openPage,
	pageOf,
	runScript,
	Then,
	When,
} from "./world.ts";

const SAVED = (response: { url(): string; request(): { method(): string } }) =>
	response.url().endsWith("/api/owner/standouts") &&
	response.request().method() === "POST";

When(
	/^(?:the owner )?select(?:s|ed) today's (\d+)(?:st|nd|rd|th) paper$/,
	async ({ world, browser }, position: string) => {
		const page = await pageOf(world, browser, "owner");
		const paper = nthPaper(world, world.today, Number(position));
		const saved = page.waitForResponse(SAVED);
		await page
			.locator("article.entry", { hasText: paper.title })
			.getByRole("button", { name: "Select", exact: true })
			.click();
		expect((await saved).status()).toBe(200);
		world.paper = paper;
	},
);

Given("the site can't save notes", ({ world }) => {
	world.brokenSaves.add("standouts");
});

When(
	/^(?:the owner )?writes the note "(.*)"(?: on it)? in Selected$/,
	async ({ world, browser }, note: string) => {
		const page = await pageOf(world, browser, "owner");
		await page.getByRole("link", { name: "Selected" }).click();
		const saved = page.waitForResponse(SAVED);
		const box = page.getByRole("textbox", { name: "Note" });
		await box.fill(note);
		await box.blur();
		const status = world.brokenSaves.has("standouts") ? 500 : 200;
		expect((await saved).status()).toBe(status);
	},
);

Then(
	"the note's box still reads {string}",
	async ({ world, browser }, note: string) => {
		const page = await pageOf(world, browser, "owner");
		await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue(note);
	},
);

When(
	"a visitor opens the public page the next morning",
	async ({ world, browser }) => {
		const pulled = path.join(world.dir, "pulled", "digests.js");
		fs.mkdirSync(path.dirname(pulled), { recursive: true });
		await runScript(world, "deploy/sync.ts", ["pull", "--database", pulled]);
		await runScript(world, "deploy/build-site.ts", [
			pulled,
			path.join(world.dir, "dist"),
		]);
		await world.siteWorker?.serve(path.join(world.dir, "dist"));
		world.cloud.workerUrl = (await world.siteWorker?.origin()) ?? null;
		await openPage(world, browser, "visitor", "own");
	},
);

Then("the public page opens on Selected", async ({ world, browser }) => {
	const page = await pageOf(world, browser, "visitor");
	await expect(page.locator("#selected-view")).toBeVisible();
	await expect(page.locator("#digests")).toBeHidden();
	await expect(page.getByRole("link", { name: "Selected" })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

Then(
	/^Selected lists today's (\d+)(?:st|nd|rd|th) paper under its OpenAlex topic, with the note "(.*)"$/,
	async ({ world, browser }, position: string, note: string) => {
		const page = await pageOf(world, browser, "visitor");
		const paper = nthPaper(world, world.today, Number(position));
		await page
			.locator("#selected-view .label", { hasText: OPENALEX_TOPIC })
			.click();
		const listed = page.locator("#selected-view .standout", {
			hasText: paper.title,
		});
		await expect(listed.locator(".standout__text")).toHaveText(note);
	},
);
