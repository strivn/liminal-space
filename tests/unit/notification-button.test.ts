// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { startStatusRegion } from "../../site/page/dom.ts";
import {
	notificationButton,
	PUSH_UNAVAILABLE,
	showBadge,
	TURN_OFF_NOTIFICATIONS,
	TURN_ON_NOTIFICATIONS,
} from "../../site/page/notifications.ts";

type Permission = "default" | "granted" | "denied";

function browser(options: {
	permission: Permission;
	subscribed?: boolean;
	answer?: Permission;
}) {
	const fakeNotification = Object.assign(() => {}, {
		permission: options.permission,
		requestPermission: async (): Promise<Permission> => "default",
	});
	const requestPermission = vi.fn(async () => {
		fakeNotification.permission = options.answer || "granted";
		return fakeNotification.permission;
	});
	fakeNotification.requestPermission = requestPermission;
	vi.stubGlobal("Notification", fakeNotification);
	vi.stubGlobal("PushManager", class {});
	let held: boolean | undefined = options.subscribed;
	const unsubscribe = vi.fn(async () => {
		held = false;
		return true;
	});
	const subscription = Object.defineProperty(
		{
			endpoint: "https://web.push.apple.com/abc",
			keys: { p256dh: "k", auth: "a" },
		},
		"unsubscribe",
		{ value: unsubscribe },
	);
	const subscribe = vi.fn(async () => {
		held = true;
		return subscription;
	});
	const register = vi.fn(async () => ({
		pushManager: {
			subscribe: subscribe,
			getSubscription: async () => (held ? subscription : null),
		},
	}));
	Object.defineProperty(navigator, "serviceWorker", {
		value: {
			register: register,
			ready: Promise.resolve(),
			getRegistration: async () => {
				if (held === undefined) return undefined;
				return {
					pushManager: {
						getSubscription: async () => (held ? subscription : null),
					},
				};
			},
		},
		configurable: true,
	});
	return { requestPermission, register, subscribe, subscription, unsubscribe };
}

function site(options: { key?: unknown; postStatus?: number } = {}) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		calls.push({ url: url, init: init });
		if (init?.method === "POST")
			return new Response(null, { status: options.postStatus || 204 });
		if (options.key === null) return new Response("{}", { status: 503 });
		return new Response(JSON.stringify(options.key || { publicKey: "AQID" }), {
			status: 200,
		});
	});
	return calls;
}

beforeEach(() => {
	startStatusRegion();
});

afterEach(() => {
	localStorage.clear();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(navigator, "serviceWorker");
	document.body.replaceChildren();
});

describe("the button", () => {
	test("a browser that supports notifications and was never asked shows the Turn on notifications button", () => {
		browser({ permission: "default" });
		const button = notificationButton();
		expect(button?.textContent).toBe(TURN_ON_NOTIFICATIONS);
		expect(button?.hidden).toBe(false);
	});

	test("a browser without push gets no switch", () => {
		browser({ permission: "default" });
		Reflect.deleteProperty(window, "PushManager");
		expect(notificationButton()).toBeNull();

		browser({ permission: "default" });
		Reflect.deleteProperty(navigator, "serviceWorker");
		expect(notificationButton()).toBeNull();
	});

	test.each([
		["granted", true, TURN_OFF_NOTIFICATIONS],
		["granted", false, TURN_ON_NOTIFICATIONS],
		["granted", undefined, TURN_ON_NOTIFICATIONS],
		["default", true, TURN_ON_NOTIFICATIONS],
		["denied", true, TURN_ON_NOTIFICATIONS],
	] as const)(
		"after a reload the switch shows the real state (permission %s, subscribed %s)",
		async (permission, subscribed, label) => {
			browser({
				permission,
				...(subscribed === undefined ? {} : { subscribed }),
			});
			const button = notificationButton() as HTMLButtonElement;
			await vi.waitFor(() => expect(button.style.visibility).toBe(""));
			expect(button.textContent).toBe(label);
		},
	);

	test("the switch is not shown before the subscription is read", () => {
		browser({ permission: "granted", subscribed: true });
		const button = notificationButton() as HTMLButtonElement;
		expect(button.style.visibility).toBe("hidden");
	});
});

async function shownSwitch(label: string): Promise<HTMLButtonElement> {
	const button = notificationButton() as HTMLButtonElement;
	document.body.append(button);
	await vi.waitFor(() => expect(button.textContent).toBe(label));
	return button;
}

const said = () => document.querySelector('[role="status"]')?.textContent;

describe("turning notifications on", () => {
	test("a tap asks for permission at once, and a yes subscribes the device and saves the subscription on the site", async () => {
		const device = browser({ permission: "default" });
		const calls = site();
		const button = notificationButton() as HTMLButtonElement;
		document.body.append(button);
		button.click();
		// iOS: before any await
		expect(device.requestPermission).toHaveBeenCalledTimes(1);

		await vi.waitFor(() =>
			expect(button.textContent).toBe(TURN_OFF_NOTIFICATIONS),
		);
		expect(device.register).toHaveBeenCalledWith("sw.js", { scope: "./" });
		expect(device.subscribe).toHaveBeenCalledWith({
			userVisibleOnly: true,
			applicationServerKey: Uint8Array.from([1, 2, 3]),
		});
		const saved = calls.find((call) => call.init?.method === "POST");
		expect(saved?.url).toBe("../api/owner/push");
		expect(saved?.init?.headers).toMatchObject({ "X-Liminal": "1" });
		expect(JSON.parse(String(saved?.init?.body))).toEqual(device.subscription);
	});

	test("a second tap while the switch is working does nothing", async () => {
		const device = browser({ permission: "default" });
		site();
		const button = notificationButton() as HTMLButtonElement;
		document.body.append(button);
		button.click();
		button.click();
		await vi.waitFor(() =>
			expect(button.textContent).toBe(TURN_OFF_NOTIFICATIONS),
		);
		expect(device.requestPermission).toHaveBeenCalledTimes(1);
		expect(device.subscribe).toHaveBeenCalledTimes(1);
	});

	test("answering no subscribes nothing, and the switch stays and says why", async () => {
		const device = browser({ permission: "default", answer: "denied" });
		const calls = site();
		const button = notificationButton() as HTMLButtonElement;
		document.body.append(button);
		button.click();
		await vi.waitFor(() =>
			expect(said()).toContain(
				"Notifications weren't turned on: this browser blocks them",
			),
		);
		expect(button.textContent).toBe(TURN_ON_NOTIFICATIONS);
		expect(device.register).not.toHaveBeenCalled();
		expect(calls).toHaveLength(0);
	});

	test("closing the browser's question leaves the switch off, even with an old subscription", async () => {
		const device = browser({
			permission: "default",
			answer: "default",
			subscribed: true,
		});
		site();
		const button = notificationButton() as HTMLButtonElement;
		document.body.append(button);
		button.click();
		await new Promise((done) => setTimeout(done, 0));
		expect(device.requestPermission).toHaveBeenCalledTimes(1);
		expect(button.textContent).toBe(TURN_ON_NOTIFICATIONS);
		expect(said()).toBe("");
	});

	test.each([
		[
			"a site that has no key to give",
			{ key: null },
			"the site can't send notifications",
		],
		[
			"a site that does not take the subscription",
			{ postStatus: 500 },
			"couldn't reach the site",
		],
	])(
		"%s leaves the switch off and says why",
		async (_name, options, reason) => {
			browser({ permission: "default" });
			site(options);
			const button = notificationButton() as HTMLButtonElement;
			document.body.append(button);
			button.click();
			await vi.waitFor(() =>
				expect(said()).toContain(`Notifications weren't turned on: ${reason}`),
			);
			expect(button.textContent).toBe(TURN_ON_NOTIFICATIONS);
		},
	);
});

describe("turning notifications off", () => {
	test("a tap removes the device from the site's list and ends the browser's subscription", async () => {
		const device = browser({ permission: "granted", subscribed: true });
		const calls = site();
		const button = await shownSwitch(TURN_OFF_NOTIFICATIONS);
		button.click();
		await vi.waitFor(() =>
			expect(button.textContent).toBe(TURN_ON_NOTIFICATIONS),
		);
		const removed = calls.find((call) => call.init?.method === "POST");
		expect(removed?.url).toBe("../api/owner/push/off");
		expect(removed?.init?.headers).toMatchObject({ "X-Liminal": "1" });
		expect(JSON.parse(String(removed?.init?.body))).toEqual({
			endpoint: device.subscription.endpoint,
		});
		expect(device.unsubscribe).toHaveBeenCalledTimes(1);
	});

	test("when the site can't remove the device, the page says so, and a second tap turns them off", async () => {
		const device = browser({ permission: "granted", subscribed: true });
		const options = { postStatus: 500 };
		site(options);
		const button = await shownSwitch(TURN_OFF_NOTIFICATIONS);
		button.click();
		await vi.waitFor(() =>
			expect(said()).toContain(
				"Notifications weren't turned off: couldn't reach the site",
			),
		);
		expect(button.textContent).toBe(TURN_OFF_NOTIFICATIONS);
		expect(device.unsubscribe).not.toHaveBeenCalled();

		options.postStatus = 204;
		button.click();
		await vi.waitFor(() =>
			expect(button.textContent).toBe(TURN_ON_NOTIFICATIONS),
		);
	});

	test.each([
		["answers no", () => Promise.resolve(false)],
		["fails", () => Promise.reject(new Error("refused"))],
	])(
		"when the browser %s to ending the subscription, the page says so, and a second tap turns them off",
		async (_name, refusal) => {
			const device = browser({ permission: "granted", subscribed: true });
			device.unsubscribe.mockImplementationOnce(refusal);
			vi.spyOn(console, "error").mockImplementation(() => {});
			site();
			const button = await shownSwitch(TURN_OFF_NOTIFICATIONS);
			button.click();
			await vi.waitFor(() =>
				expect(said()).toContain(
					"Notifications weren't turned off: the browser didn't stop them",
				),
			);
			await vi.waitFor(() =>
				expect(button.textContent).toBe(TURN_OFF_NOTIFICATIONS),
			);
			button.click();
			await vi.waitFor(() =>
				expect(button.textContent).toBe(TURN_ON_NOTIFICATIONS),
			);
		},
	);

	test("turning them off after the sign-in ended says so", async () => {
		browser({ permission: "granted", subscribed: true });
		site({ postStatus: 403 });
		const button = await shownSwitch(TURN_OFF_NOTIFICATIONS);
		button.click();
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain(
				"Notifications weren't turned off: your sign-in ended",
			),
		);
	});
});

describe("the badge", () => {
	const badges = () => {
		const setAppBadge = vi.fn(async () => {});
		const clearAppBadge = vi.fn(async () => {});
		Object.defineProperty(navigator, "setAppBadge", {
			value: setAppBadge,
			configurable: true,
		});
		Object.defineProperty(navigator, "clearAppBadge", {
			value: clearAppBadge,
			configurable: true,
		});
		return { setAppBadge, clearAppBadge };
	};
	afterEach(() => {
		Reflect.deleteProperty(navigator, "setAppBadge");
		Reflect.deleteProperty(navigator, "clearAppBadge");
	});

	test("the badge is set to the given count, and a count of 0 clears it", async () => {
		browser({ permission: "granted", subscribed: true });
		const badge = badges();
		await showBadge(3);
		expect(badge.setAppBadge).toHaveBeenCalledWith(3);
		await showBadge(0);
		expect(badge.clearAppBadge).toHaveBeenCalledTimes(1);
		expect(badge.setAppBadge).toHaveBeenCalledTimes(1);
	});

	test("without permission, or where the badge isn't supported, nothing is set and nothing fails", async () => {
		browser({ permission: "default" });
		const badge = badges();
		await showBadge(3);
		expect(badge.setAppBadge).not.toHaveBeenCalled();

		browser({ permission: "granted" });
		Reflect.deleteProperty(navigator, "setAppBadge");
		await expect(showBadge(3)).resolves.toBeUndefined();
	});

	test("when the browser refuses the badge, a warning is logged and nothing fails", async () => {
		browser({ permission: "granted" });
		const badge = badges();
		badge.setAppBadge.mockRejectedValue(new Error("refused"));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await expect(showBadge(2)).resolves.toBeUndefined();
		expect(warn).toHaveBeenCalled();
	});

	test("a badge count given before notifications are allowed is shown once they are turned on", async () => {
		const device = browser({ permission: "default" });
		site();
		const badge = badges();
		await showBadge(5);
		expect(badge.setAppBadge).not.toHaveBeenCalled();

		const button = notificationButton() as HTMLButtonElement;
		document.body.append(button);
		(Notification as unknown as { permission: Permission }).permission =
			"granted";
		button.click();
		await vi.waitFor(() => expect(badge.setAppBadge).toHaveBeenCalledWith(5));
		expect(device.subscribe).toHaveBeenCalledTimes(1);
	});
});

test("when the site fails to save a push subscription, the browser unsubscribes so the switch stays off", async () => {
	const device = browser({ permission: "default" });
	site({ postStatus: 500 });
	const button = notificationButton() as HTMLButtonElement;
	document.body.append(button);
	button.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="status"]')?.textContent).toContain(
			"Notifications weren't turned on: couldn't reach the site",
		),
	);
	expect(device.unsubscribe).toHaveBeenCalledTimes(1);
	expect(button.isConnected).toBe(true);

	(Notification as unknown as { permission: Permission }).permission =
		"granted";
	const nextButton = notificationButton() as HTMLButtonElement;
	document.body.append(nextButton);
	await vi.waitFor(() => expect(nextButton.style.visibility).toBe(""));
	expect(nextButton.textContent).toBe(TURN_ON_NOTIFICATIONS);
});

test.each(["GET", "POST"])(
	"turning notifications on after the sign-in ended (%s) says so, with Reload",
	async (method) => {
		browser({ permission: "default" });
		site();
		const answered = window.fetch;
		vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
			if ((init?.method ?? "GET") !== method) return answered(url, init);
			// Followed, the login page fails
			if (init?.redirect !== "manual") throw new TypeError("Failed to fetch");
			return { type: "opaqueredirect", status: 0 };
		});
		const button = notificationButton() as HTMLButtonElement;
		document.body.append(button);
		button.click();
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain(
				"Notifications weren't turned on: your sign-in ended",
			),
		);
		expect(
			[...document.querySelectorAll("button")].map((one) => one.textContent),
		).toContain("Reload");
	},
);

type Rules = { createScriptURL: (input: string) => string };

// The browser's policy factory
function trustedTypesBrowser() {
	const made: { name: string; rules: Rules }[] = [];
	vi.stubGlobal("trustedTypes", {
		createPolicy: (name: string, rules: Rules) => {
			made.push({ name: name, rules: rules });
			return {
				createScriptURL: (input: string) => ({
					trusted: rules.createScriptURL(input),
				}),
			};
		},
	});
	return made;
}

test("security: the page's policy passes its own service worker's address and throws for every other", async () => {
	history.replaceState(null, "", "/liminal-space/owner/");
	vi.resetModules();
	const fresh = await import("../../site/page/notifications.ts");
	const device = browser({ permission: "default" });
	site();
	const made = trustedTypesBrowser();
	const button = fresh.notificationButton() as HTMLButtonElement;
	document.body.append(button);
	button.click();
	await vi.waitFor(() => expect(device.register).toHaveBeenCalled());

	expect(device.register.mock.calls[0]).toEqual([
		{ trusted: "sw.js" },
		{ scope: "./" },
	]);
	expect(made.map((policy) => policy.name)).toEqual(["service-worker"]);
	const rules = made[0]?.rules as Rules;
	const own = new URL("sw.js", location.href).href;
	expect(rules.createScriptURL(own)).toBe(own);
	for (const other of [
		"sw.js.evil",
		"evil/sw.js",
		"../sw.js",
		"./sw.js?x=1",
		"sw.js#x",
		"//example.com/sw.js",
		"https://example.com/sw.js",
		"data:text/javascript,",
		"app.js",
		"",
	]) {
		expect(() => rules.createScriptURL(other), other).toThrow(TypeError);
	}
});

test("a browser that remembered a failure to subscribe under the old policy is offered the button again", () => {
	browser({ permission: "default" });
	localStorage.setItem("liminal-push-unavailable", "1");
	expect(notificationButton()).not.toBeNull();
});

async function failToSubscribe(): Promise<HTMLButtonElement> {
	const device = browser({ permission: "default" });
	device.subscribe.mockRejectedValue(new Error("no push service"));
	site();
	vi.spyOn(console, "error").mockImplementation(() => {});
	const button = notificationButton() as HTMLButtonElement;
	document.body.append(button);
	button.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="status"]')?.textContent).toContain(
			PUSH_UNAVAILABLE,
		),
	);
	return button;
}

test("A browser that fails to subscribe says it can't receive notifications and hides the link", async () => {
	const button = await failToSubscribe();
	expect(button.isConnected).toBe(false);
});

test("A browser that failed to subscribe before shows no link on the next visit", async () => {
	await failToSubscribe();
	document.body.replaceChildren();
	expect(notificationButton()).toBeNull();
});
