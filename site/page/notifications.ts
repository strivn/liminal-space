import { isJsonObject } from "../../shared/narrow.ts";
import { SERVICE_WORKER_POLICY } from "../../shared/notify-protocol.ts";
import { el } from "./dom.ts";
import {
	failureOf,
	notice,
	OWNER_API,
	postChange,
	SIGNED_OUT,
	UNREACHABLE,
} from "./owner.ts";
import type { Day, ReadState } from "./types.ts";

export const TURN_ON_NOTIFICATIONS = "Turn on notifications";
export const PUSH_UNAVAILABLE = "This browser can't receive notifications";

const SERVICE_WORKER = "sw.js";
const PUSH_UNAVAILABLE_KEY = "liminal-push-refused";

let latestUnread = 0;

function canTakeNotifications(): boolean {
	return (
		typeof Notification !== "undefined" &&
		"serviceWorker" in navigator &&
		"PushManager" in window
	);
}

async function holdsSubscription(): Promise<boolean> {
	const registration = await navigator.serviceWorker.getRegistration();
	if (registration === undefined) return false;
	return (await registration.pushManager.getSubscription()) !== null;
}

// The one script address allowed
function serviceWorkerOnly(input: string): string {
	const address = (url: string) => new URL(url, location.href).href;
	if (address(input) !== address(SERVICE_WORKER))
		throw new TypeError("Only the page's service worker may load");
	return input;
}

type ScriptPolicy = { createScriptURL: (input: string) => unknown };
type PolicyFactory = {
	createPolicy: (
		name: string,
		rules: { createScriptURL: (input: string) => string },
	) => ScriptPolicy;
};

let policy: ScriptPolicy | null = null;

function serviceWorkerAddress(): string {
	// Missing from TypeScript's DOM types
	const { trustedTypes } = window as { trustedTypes?: PolicyFactory };
	if (trustedTypes === undefined) return SERVICE_WORKER;
	policy ??= trustedTypes.createPolicy(SERVICE_WORKER_POLICY, {
		createScriptURL: serviceWorkerOnly,
	});
	// register() is typed for strings
	return policy.createScriptURL(SERVICE_WORKER) as string;
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
	const binary = atob(key.replaceAll("-", "+").replaceAll("_", "/"));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function subscribeThisDevice(): Promise<string | null> {
	// Access redirects ended sign-ins
	const key = await fetch(`${OWNER_API}push`, { redirect: "manual" }).catch(
		() => null,
	);
	if (key === null) return UNREACHABLE;
	if (failureOf(key) === SIGNED_OUT) return SIGNED_OUT;
	const json: unknown = await key.json().catch(() => null);
	if (
		key.status !== 200 ||
		!isJsonObject(json) ||
		typeof json.publicKey !== "string"
	) {
		return "the site can't send notifications";
	}
	const registration = await navigator.serviceWorker.register(
		serviceWorkerAddress(),
		{ scope: "./" },
	);
	await navigator.serviceWorker.ready;
	const subscription = await registration.pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: keyBytes(json.publicKey),
	});
	const answer = await postChange("push", JSON.stringify(subscription));
	if (answer?.status !== 204) {
		await subscription.unsubscribe().catch(() => {});
		return failureOf(answer) ?? UNREACHABLE;
	}
	return null;
}

// Ask from the tap (iOS)
async function turnOn(button: HTMLButtonElement): Promise<void> {
	const permission = await Notification.requestPermission();
	if (permission !== "granted") {
		button.remove();
		return;
	}
	let problem: string | null;
	try {
		problem = await subscribeThisDevice();
	} catch (error) {
		console.error("Notifications couldn't be turned on:", error);
		notice(PUSH_UNAVAILABLE);
		rememberPushUnavailable();
		button.remove();
		return;
	}
	if (problem !== null) {
		notice(`Notifications weren't turned on: ${problem}`);
		return;
	}
	button.remove();
	await showBadge(latestUnread);
}

function rememberPushUnavailable(): void {
	try {
		localStorage.setItem(PUSH_UNAVAILABLE_KEY, "1");
	} catch {
		// Link returns next visit
	}
}

function pushUnavailableRemembered(): boolean {
	try {
		return localStorage.getItem(PUSH_UNAVAILABLE_KEY) === "1";
	} catch {
		return false;
	}
}

export function notificationButton(): HTMLButtonElement | null {
	if (
		!canTakeNotifications() ||
		Notification.permission === "denied" ||
		pushUnavailableRemembered()
	) {
		return null;
	}
	const button = el(
		"button",
		{ type: "button", class: "notify-button" },
		TURN_ON_NOTIFICATIONS,
	);
	button.addEventListener("click", () => {
		turnOn(button).catch((error) => {
			console.error("Notifications couldn't be turned on:", error);
		});
	});
	if (Notification.permission === "granted") {
		button.hidden = true;
		holdsSubscription()
			.then((holds) => {
				if (holds) button.remove();
				else button.hidden = false;
			})
			.catch((error) => {
				console.error("The push subscription couldn't be read:", error);
				button.remove();
			});
	}
	return button;
}

export function unreadToday(
	days: Day[],
	state: ReadState,
	today: string,
): number {
	const day = days.find((each) => each.date === today);
	if (day === undefined) return 0;
	let unread = 0;
	for (const entry of day.entries) {
		if (entry.type === "paper" && state[entry.id] === undefined) unread += 1;
	}
	return unread;
}

export async function showBadge(unread: number): Promise<void> {
	latestUnread = unread;
	if (
		typeof Notification === "undefined" ||
		Notification.permission !== "granted" ||
		!("setAppBadge" in navigator)
	) {
		return;
	}
	try {
		if (unread > 0) {
			await navigator.setAppBadge(unread);
		} else {
			await navigator.clearAppBadge();
		}
	} catch (error) {
		console.warn("The app badge couldn't be set:", error);
	}
}
