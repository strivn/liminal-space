import { expect } from "@playwright/test";
import { newDevice } from "../fixtures/web-push-device.ts";
import { SITE_ORIGIN } from "../fixtures/worker-in-node.ts";
import { openPage, paperOn, Then, When, type World } from "./world.ts";

const ENDPOINT = "https://web.push.apple.com/wpush/scenario";

// Stands in for the push service
async function standInPushService(world: World) {
	const { subscription } = newDevice(ENDPOINT);
	world.contextSetups.push(async (context) => {
		await context.grantPermissions(["notifications"], { origin: SITE_ORIGIN });
		await context.addInitScript(({ endpoint, p256dh, auth }) => {
			const held = "stand-in-subscription";
			const given = {
				endpoint: endpoint,
				toJSON: () => ({ endpoint, keys: { p256dh, auth } }),
				unsubscribe: async () => {
					localStorage.removeItem(held);
					return true;
				},
			} as unknown as PushSubscription;
			PushManager.prototype.subscribe = async () => {
				localStorage.setItem(held, "1");
				return given;
			};
			PushManager.prototype.getSubscription = async () =>
				localStorage.getItem(held) === null ? null : given;
		}, subscription);
	});
}

async function notifiedDevices(world: World): Promise<string[]> {
	const db = world.cloud.db;
	if (db === null) throw new Error("the Worker has no database");
	const rows = await db
		.prepare("SELECT endpoint FROM push_subscriptions")
		.all();
	return rows.results.map((row) =>
		String((row as { endpoint: unknown }).endpoint),
	);
}

When(
	"the owner opens their page and turns on notifications",
	async ({ world, browser }) => {
		world.allowServiceWorkers = true;
		world.days.set(world.today, [paperOn(world.today, 0, 1)]);
		await standInPushService(world);
		const page = await openPage(world, browser, "owner");
		await page.getByRole("button", { name: "Turn on notifications" }).click();
	},
);

Then("the site can notify this device", async ({ world }) => {
	await expect.poll(() => notifiedDevices(world)).toEqual([ENDPOINT]);
});

When("the owner turns off notifications", async ({ world }) => {
	const page = world.pages.get("owner");
	if (page === undefined) throw new Error("the owner has no page open");
	await page.getByRole("button", { name: "Turn off notifications" }).click();
});

Then("the site no longer notifies this device", async ({ world }) => {
	await expect.poll(() => notifiedDevices(world)).toEqual([]);
});
