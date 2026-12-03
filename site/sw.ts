import { NOTIFY_TITLE, notifyPayloadOf } from "../shared/notify-protocol.ts";

const scope = self as unknown as ServiceWorkerGlobalScope;

const OWNER_PAGE = "/liminal-space/owner/";
const ICON = "../app-icon/apple-touch-icon.png";

async function showPush(event: PushEvent): Promise<void> {
	let data: unknown = null;
	try {
		data = event.data?.json();
	} catch {
		data = null;
	}
	const payload = notifyPayloadOf(data);
	if (payload === null) {
		await scope.registration.showNotification(NOTIFY_TITLE, { icon: ICON });
		return;
	}
	await scope.registration.showNotification(NOTIFY_TITLE, {
		body: payload.line,
		icon: ICON,
		tag: payload.kind,
	});
	try {
		if (payload.badge > 0) {
			await scope.navigator.setAppBadge(payload.badge);
		} else {
			await scope.navigator.clearAppBadge();
		}
	} catch {
		// Badging API is optional
	}
}

async function openOwnerPage(): Promise<void> {
	const windows = await scope.clients.matchAll({
		type: "window",
		includeUncontrolled: true,
	});
	for (const open of windows) {
		if (new URL(open.url).pathname.startsWith(OWNER_PAGE)) {
			// biome-ignore lint/performance/noAwaitInLoops: focus one window, then stop
			await open.focus();
			return;
		}
	}
	await scope.clients.openWindow(OWNER_PAGE);
}

scope.addEventListener("push", (event) => {
	event.waitUntil(showPush(event));
});
scope.addEventListener("notificationclick", (event) => {
	event.notification.close();
	event.waitUntil(openOwnerPage());
});
