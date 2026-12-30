import type { Browser, BrowserContext, Page } from "@playwright/test";

const idle: BrowserContext[] = [];
// Keeps the idle process alive
const blankPages = new WeakMap<BrowserContext, Page>();

export async function borrowProfile(browser: Browser): Promise<BrowserContext> {
	const waiting = idle.pop();
	if (waiting !== undefined) return waiting;
	const context = await browser.newContext();
	blankPages.set(context, await context.newPage());
	return context;
}

export async function returnProfile(context: BrowserContext): Promise<void> {
	const blank = blankPages.get(context);
	if (blank === undefined) {
		await context.close();
		return;
	}
	const used = context.pages().filter((page) => page !== blank);
	await Promise.all(used.map((page) => page.close()));
	await context.unrouteAll({ behavior: "wait" });
	await context.clearPermissions();
	// Cookies, localStorage and IndexedDB
	await context.setStorageState({ cookies: [], origins: [] });
	idle.push(context);
}
