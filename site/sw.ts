import { isJsonObject } from "../shared/narrow.ts";
import {
	NOTIFY_TITLE,
	notifyPayloadOf,
	type ThreadRequest,
} from "../shared/notify-protocol.ts";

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
	if (payload.kind === "reply") {
		await scope.registration.showNotification(NOTIFY_TITLE, {
			body: payload.line,
			icon: ICON,
			tag: `reply:${payload.entryId}`,
			data: { entryId: payload.entryId },
		});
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

function entryIdOf(data: unknown): string | null {
	if (isJsonObject(data) && typeof data.entryId === "string") {
		return data.entryId;
	}
	return null;
}

async function openOwnerPage(entryId: string | null): Promise<void> {
	const windows = await scope.clients.matchAll({
		type: "window",
		includeUncontrolled: true,
	});
	const open = windows.find((each) =>
		new URL(each.url).pathname.startsWith(OWNER_PAGE),
	);
	if (open !== undefined) {
		// A reload would lose drafts
		if (entryId !== null) {
			const request: ThreadRequest = { kind: "open-thread", entryId: entryId };
			open.postMessage(request);
		}
		await open.focus();
		return;
	}
	let address = OWNER_PAGE;
	if (entryId !== null) {
		address = `${OWNER_PAGE}?comments=open#${encodeURIComponent(entryId)}`;
	}
	await scope.clients.openWindow(address);
}

scope.addEventListener("push", (event) => {
	event.waitUntil(showPush(event));
});
scope.addEventListener("notificationclick", (event) => {
	event.notification.close();
	event.waitUntil(openOwnerPage(entryIdOf(event.notification.data)));
});
