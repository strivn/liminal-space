import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	test,
	vi,
} from "vitest";
import { MAX_OWNER_BODY_BYTES } from "../../shared/owner-protocol.ts";
import {
	type Device,
	newDevice,
	newVapidKeys,
	type PushServer,
	startPushService,
} from "../fixtures/web-push-device.ts";
import {
	type Access,
	loadNotify,
	loadWorker,
	migratedDatabase,
	ownerRequest,
	startAccess,
	workerEnv,
} from "../fixtures/worker-in-node.ts";
import { type AnthropicAnswer, makeGate } from "../support/cloud.ts";
import { ASK_PATH, postToSite } from "../support/owner.ts";
import {
	emptyComments,
	type OwnerWorker,
	startOwnerWorker,
} from "../support/owner-worker.ts";

const PUSH_ROUTE = "/liminal-space/api/owner/push";
const REMOVE_ROUTE = `${PUSH_ROUTE}/off`;
const VAPID_PUBLIC_KEY = `BPublic${"A".repeat(80)}`;
const VAPID_PRIVATE_SECRET = `private-${crypto.randomUUID()}`;

let access: Access;
let db: DatabaseSync;
let logged: string[];

let pushService: PushServer;
const vapid = newVapidKeys();

beforeAll(async () => {
	access = await startAccess();
	pushService = await startPushService();
});
afterAll(async () => {
	await access.close();
	await pushService.close();
});
beforeEach(() => {
	pushService.requests.length = 0;
	pushService.answers.clear();
	pushService.silent.clear();
	pushService.redirects.clear();
	db = migratedDatabase();
	logged = [];
	vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
		logged.push(parts.map(String).join(" "));
	});
});
afterEach(() => {
	vi.restoreAllMocks();
});

// `n` makes the endpoint unique
function subscription(n: number, host = "web.push.apple.com") {
	return {
		endpoint: `https://${host}/wpush/v2/device-${n}`,
		keys: { p256dh: "B".repeat(87), auth: "C".repeat(22) },
	};
}

async function askWorker(
	options: Parameters<typeof ownerRequest>[2],
	extra: Record<string, unknown> = {},
	route = PUSH_ROUTE,
) {
	const worker = await loadWorker();
	const env = workerEnv(access, db, {
		VAPID_PUBLIC_KEY: VAPID_PUBLIC_KEY,
		VAPID_PRIVATE_KEY: VAPID_PRIVATE_SECRET,
		...extra,
	});
	const request = await ownerRequest(access, route, options);
	return await worker.fetch(request, env);
}

function savedEndpoints(): string[] {
	return db
		.prepare("SELECT endpoint FROM push_subscriptions ORDER BY id")
		.all()
		.map((row) => String(row.endpoint));
}

test("security: a subscription is saved only from the owner, with the site's Origin and the X-Liminal header", async () => {
	const body = JSON.stringify(subscription(1));
	const refused: [string, Parameters<typeof ownerRequest>[2]][] = [
		["no Access token", { body, email: null }],
		["another person's token", { body, email: "someone@example.com" }],
		["another site's Origin", { body, origin: "https://example.org" }],
		["no Origin", { body, origin: null }],
		["no X-Liminal header", { body, liminal: null }],
		["X-Liminal other than 1", { body, liminal: "0" }],
	];
	for (const [what, options] of refused) {
		const answer = await askWorker(options);
		assert.equal(answer.status, 403, what);
		assert.deepEqual(savedEndpoints(), [], `${what} saved a subscription`);
	}
	const saved = await askWorker({ body });
	assert.equal(saved.status, 204);
	assert.deepEqual(savedEndpoints(), [subscription(1).endpoint]);
});

test("security: a subscription whose endpoint is not https on Apple's, Google's, Mozilla's or Microsoft's push service is refused", async () => {
	const accepted = [
		"https://web.push.apple.com/QGxy",
		"https://fcm.googleapis.com/fcm/send/abc",
		"https://updates.push.services.mozilla.com/wpush/v2/abc",
		"https://wns2-sg2p.notify.windows.com/w/?token=abc",
	];
	const refused = [
		"http://web.push.apple.com/QGxy",
		"https://example.org/push",
		"https://fcm.googleapis.com.example.org/fcm/send/abc",
		"https://notpush.apple.com/x",
		"https://web.push.apple.com.evil.example/x",
		"https://web.push.apple.com@example.org/x",
		"https://user:password@fcm.googleapis.com/x",
		"https://fcm.googleapis.com:8443/x",
		"https://fcm.googleapis.com./x",
		"https://127.0.0.1/x",
		"https://localhost/x",
		"https://fcm.googleapis.com/x\n.example.org",
		"web.push.apple.com/x",
		"",
	];
	for (const [n, endpoint] of accepted.entries()) {
		const answer = await askWorker({
			body: JSON.stringify({ ...subscription(n), endpoint }),
		});
		assert.equal(answer.status, 204, endpoint);
	}
	assert.equal(savedEndpoints().length, accepted.length);
	for (const endpoint of refused) {
		const answer = await askWorker({
			body: JSON.stringify({ ...subscription(9), endpoint }),
		});
		assert.equal(answer.status, 400, endpoint);
	}
	assert.deepEqual(savedEndpoints(), accepted);
});

test("security: a subscription body over the owner routes' size limit is refused", async () => {
	const padding = "x".repeat(MAX_OWNER_BODY_BYTES);
	const answer = await askWorker({
		body: JSON.stringify({ ...subscription(1), padding }),
	});
	assert.equal(answer.status, 413);
	assert.deepEqual(savedEndpoints(), []);
});

test("security: at most 4 subscriptions are kept with the oldest replaced first, and a device that subscribes again becomes the newest", async () => {
	for (let n = 1; n <= 5; n++) {
		const answer = await askWorker({ body: JSON.stringify(subscription(n)) });
		assert.equal(answer.status, 204);
	}
	assert.deepEqual(
		savedEndpoints(),
		[2, 3, 4, 5].map((n) => subscription(n).endpoint),
	);

	// Same device keeps one row
	const again = {
		...subscription(3),
		keys: { p256dh: "D".repeat(87), auth: "E".repeat(22) },
	};
	await askWorker({ body: JSON.stringify(again) });
	assert.deepEqual(
		savedEndpoints(),
		[2, 4, 5, 3].map((n) => subscription(n).endpoint),
	);
	const keys = db
		.prepare("SELECT p256dh, auth FROM push_subscriptions WHERE endpoint = ?")
		.get(again.endpoint);
	assert.deepEqual({ ...keys }, again.keys);
});

async function removeDevice(options: Parameters<typeof ownerRequest>[2]) {
	return askWorker(options, {}, REMOVE_ROUTE);
}

test("security: a device is removed from the list only by the owner, with the site's Origin and the X-Liminal header", async () => {
	await askWorker({ body: JSON.stringify(subscription(1)) });
	const body = JSON.stringify({ endpoint: subscription(1).endpoint });
	const refused: [string, Parameters<typeof ownerRequest>[2]][] = [
		["no Access token", { body, email: null }],
		["another person's token", { body, email: "someone@example.com" }],
		["another site's Origin", { body, origin: "https://example.org" }],
		["no Origin", { body, origin: null }],
		["no X-Liminal header", { body, liminal: null }],
	];
	for (const [what, options] of refused) {
		const answer = await removeDevice(options);
		assert.equal(answer.status, 403, what);
		assert.equal(savedEndpoints().length, 1, `${what} removed the device`);
	}
	assert.equal((await removeDevice({ body })).status, 204);
	assert.deepEqual(savedEndpoints(), []);
});

test("removing a device leaves the other devices, and removing it again succeeds", async () => {
	for (const n of [1, 2, 3])
		await askWorker({ body: JSON.stringify(subscription(n)) });
	const body = JSON.stringify({ endpoint: subscription(2).endpoint });
	assert.equal((await removeDevice({ body })).status, 204);
	assert.equal((await removeDevice({ body })).status, 204);
	assert.deepEqual(
		savedEndpoints(),
		[1, 3].map((n) => subscription(n).endpoint),
	);
});

test("a removal that names no device is refused, and nothing is removed", async () => {
	await askWorker({ body: JSON.stringify(subscription(1)) });
	for (const body of ["{}", '{"endpoint":7}', '{"endpoint":""}', "[]"]) {
		assert.equal((await removeDevice({ body })).status, 400, body);
	}
	assert.equal(savedEndpoints().length, 1);
});

// Sending

// A Sunday, in Jakarta time
const TODAY = "2026-09-27";
const TOMORROW = "2026-09-28";
const QUARTER = 15;
const MIDDAY_WINDOW = [13 * 60, 14 * 60 + 45] as const;
const NIGHT_WINDOW = [20 * 60, 23 * 60 + 45] as const;
const atMinute = (date: string, minute: number) =>
	new Date(Date.parse(`${date}T00:00:00+07:00`) + minute * 60_000);

async function slotAt(
	kind: "midday" | "night",
	date: string,
	laterMinutes = 0,
) {
	const { reminderSlot } = await loadNotify();
	return atMinute(date, reminderSlot(kind, date) + laterMinutes);
}

// Minutes at which a run sent something
async function sendMinutes(
	date: string,
	[first, last]: readonly [number, number],
) {
	const minutes: number[] = [];
	for (let minute = first; minute <= last; minute += QUARTER) {
		const before = pushService.requests.length;
		await cronAt(atMinute(date, minute));
		if (pushService.requests.length > before) {
			minutes.push(minute);
		}
	}
	return minutes;
}

// Paper id is its number
let nextEntry = 1;
function addEntries(date: string, types: string[]): string[] {
	const insert = db.prepare(
		"INSERT INTO entries (id, date, seq, json, updated) VALUES (?, ?, ?, ?, '2026-09-27T00:00:00Z')",
	);
	return types.map((type) => {
		const n = nextEntry++;
		const id =
			type === "paper"
				? `arxiv:2609.${String(n).padStart(5, "0")}`
				: `${type}:${n}`;
		insert.run(
			id,
			date,
			n,
			JSON.stringify({ id: id, type: type, title: `Secret title ${n}` }),
		);
		return id;
	});
}
function markRead(id: string, date: string) {
	db.prepare(
		"INSERT INTO read_state (entry_id, depth, date) VALUES (?, 'abstract', ?)",
	).run(id, date);
}

let nextDevice = 1;
function subscribeDevice(): Device {
	const n = nextDevice++;
	const device = newDevice(`https://web.push.apple.com/wpush/device-${n}`);
	db.prepare(
		"INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)",
	).run(
		device.subscription.endpoint,
		device.subscription.p256dh,
		device.subscription.auth,
	);
	return device;
}

async function cronAt(time: Date, extra: Record<string, unknown> = {}) {
	const worker = await loadWorker();
	const env = workerEnv(access, db, {
		VAPID_PUBLIC_KEY: vapid.publicKey,
		VAPID_PRIVATE_KEY: vapid.privateKey,
		PUSH_SERVICE_ORIGIN: pushService.origin,
		PUSH_TIMEOUT_MS: "300",
		...extra,
	});
	await worker.scheduled(
		{ cron: "*/15 * * * *", scheduledTime: time.getTime() },
		env,
	);
}

function payloadsTo(device: Device) {
	const path = new URL(device.subscription.endpoint).pathname;
	return pushService.requests
		.filter((request) => request.path === path)
		.map((request) => device.decrypt(request.body));
}

function notifyLogs(): Record<string, unknown>[] {
	return logged
		.filter((text) => text.includes('"notify"'))
		.map((text) => JSON.parse(text));
}

test("privacy: a notification carries only its kind, one of the fixed lines and the badge, and no entry title", async () => {
	const { MIDDAY_LINES, NIGHT_LINES } = await loadNotify();
	addEntries(TODAY, ["paper", "paper", "news"]);
	const device = subscribeDevice();
	await cronAt(await slotAt("midday", TODAY));
	await cronAt(await slotAt("night", TODAY));
	const [midday, night] = payloadsTo(device) as Record<string, unknown>[];
	assert.equal(payloadsTo(device).length, 2);
	assert.equal(midday?.kind, "midday");
	assert.ok(MIDDAY_LINES.includes(String(midday?.line)));
	assert.equal(night?.kind, "night");
	assert.ok(NIGHT_LINES.includes(String(night?.line)));
	for (const payload of [midday, night]) {
		assert.deepEqual(Object.keys(payload ?? {}).sort(), [
			"badge",
			"kind",
			"line",
		]);
		assert.ok(!JSON.stringify(payload).includes("Secret title"));
	}
});
test("privacy: the badge number travels in the encrypted payload only", async () => {
	const ids = addEntries(TODAY, [
		"paper",
		"paper",
		"paper",
		"paper",
		"paper",
		"paper",
		"news",
		"news",
	]);
	// Read the day before, so today still gets its reminder
	markRead(ids[0] ?? "", "2026-09-26");
	markRead(ids[1] ?? "", "2026-09-26");
	const device = subscribeDevice();
	await cronAt(await slotAt("night", TODAY));
	const request = pushService.requests[0];
	assert.ok(request, "a push was sent");
	const payload = device.decrypt(request.body) as Record<string, unknown>;
	// 6 papers minus 2 read
	assert.equal(payload.badge, 4);
	const outside = [
		request.path,
		JSON.stringify(request.headers),
		request.body.toString("latin1"),
	].join("\n");
	assert.ok(!outside.includes("badge"), "the word badge is outside the body");
	assert.ok(
		!outside.includes(String(payload.line)),
		"the line is outside the body",
	);
});
test("privacy: the VAPID private key never appears in a response, a log line or an error", async () => {
	const failingDb = {
		prepare: () => {
			throw new Error("database failed");
		},
		batch: () => Promise.reject(new Error("database failed")),
	};
	const answers = [
		await askWorker({ method: "GET" }),
		await askWorker({ body: JSON.stringify(subscription(1)) }),
		await askWorker({ body: "not json" }),
		await askWorker({
			body: JSON.stringify({ endpoint: "https://example.org" }),
		}),
		await askWorker({ body: JSON.stringify(subscription(2, "example.org")) }),
		await askWorker({ method: "GET", email: null }),
		await askWorker(
			{ body: JSON.stringify(subscription(3)) },
			{ DB: failingDb },
		),
	];
	const texts: string[] = [];
	for (const answer of answers) {
		texts.push(await answer.text());
		texts.push(JSON.stringify([...answer.headers]));
	}
	assert.equal(answers[0]?.status, 200);
	assert.match(texts[0] ?? "", new RegExp(VAPID_PUBLIC_KEY));
	assert.equal(answers[6]?.status, 503);
	for (const text of [...texts, ...logged]) {
		assert.ok(!text.includes(VAPID_PRIVATE_SECRET), "the private key leaked");
	}
	assert.ok(logged.length >= answers.length, "the Worker logs each request");

	// Bad key, refusing, silent services
	addEntries(TODAY, ["paper"]);
	const devices = [subscribeDevice(), subscribeDevice(), subscribeDevice()];
	const path = (device: Device | undefined) =>
		new URL(device?.subscription.endpoint ?? "").pathname;
	pushService.answers.set(path(devices[1]), 500);
	pushService.silent.add(path(devices[2]));
	await cronAt(await slotAt("midday", TODAY), {
		VAPID_PRIVATE_KEY: VAPID_PRIVATE_SECRET,
	});
	db.exec("DELETE FROM notification_sends");
	await cronAt(await slotAt("midday", TODAY));
	const sendLogs = notifyLogs();
	assert.equal(sendLogs.length, 2);
	assert.equal(
		JSON.stringify(sendLogs[0]).includes("couldn't be sent"),
		true,
		"the first run failed for every device",
	);
	for (const text of logged) {
		assert.ok(!text.includes(VAPID_PRIVATE_SECRET), "the private key leaked");
		assert.ok(!text.includes(vapid.privateKey), "the real private key leaked");
	}
});

test("no notification goes out in the morning, whatever today's digest holds", async () => {
	addEntries(TODAY, ["paper", "paper", "news", "report"]);
	subscribeDevice();
	await sendMinutes(TODAY, [0, MIDDAY_WINDOW[0] - QUARTER]);
	assert.equal(pushService.requests.length, 0);
	assert.equal(
		db.prepare("SELECT COUNT(*) AS n FROM notification_sends").get()?.n,
		0,
	);
});

async function checkReminder(
	kind: "midday" | "night",
	window: readonly [number, number],
) {
	const { reminderSlot } = await loadNotify();
	const [first, last] = window;
	for (let day = 0; day < 30; day++) {
		const date = new Date(Date.UTC(2026, 8, 1 + day))
			.toISOString()
			.slice(0, 10);
		const slot = reminderSlot(kind, date);
		assert.ok(slot >= first && slot <= last, `${date} slot ${slot}`);
		assert.equal(slot % QUARTER, 0, `${date} slot ${slot} is a quarter hour`);
	}

	// Only the day with papers and no paper read that day sends
	const withPapers = "2026-09-27";
	const newsOnly = "2026-09-28";
	const withRead = "2026-09-29";
	const readYesterday = "2026-09-30";
	addEntries(withPapers, ["paper", "news"]);
	addEntries(newsOnly, ["news", "report"]);
	const [readToday] = addEntries(withRead, ["paper", "paper"]);
	markRead(readToday ?? "", withRead);
	const [readEarlier] = addEntries(readYesterday, ["paper"]);
	markRead(readEarlier ?? "", "2026-09-29");
	const device = subscribeDevice();

	assert.deepEqual(await sendMinutes(withPapers, window), [
		reminderSlot(kind, withPapers),
	]);
	assert.deepEqual(await sendMinutes(newsOnly, window), []);
	assert.deepEqual(await sendMinutes(withRead, window), []);
	assert.deepEqual(await sendMinutes(readYesterday, window), [
		reminderSlot(kind, readYesterday),
	]);
	const kinds = payloadsTo(device).map(
		(payload) => (payload as { kind: string }).kind,
	);
	assert.deepEqual(kinds, [kind, kind]);

	// Nothing after the window
	assert.deepEqual(
		await sendMinutes(withPapers, [last + QUARTER, last + 4 * QUARTER]),
		[],
	);
	assert.equal(payloadsTo(device).length, 2);
}

test("the midday reminder goes out once, at a time picked from the date between 13:00 and 14:45 in Jakarta, only when today has papers and none was marked read that day", async () => {
	await checkReminder("midday", MIDDAY_WINDOW);
});

test("the night reminder goes out once, at a time picked from the date between 20:00 and 23:45 in Jakarta, only when today has papers and none was marked read that day", async () => {
	await checkReminder("night", NIGHT_WINDOW);
});

test("a reminder whose time came while no device was subscribed goes out at the next run inside its window, and never after the window ends", async () => {
	const { reminderSlot } = await loadNotify();
	addEntries(TODAY, ["paper"]);
	addEntries(TOMORROW, ["paper"]);

	// Windows pass with no device, then a device subscribes
	assert.deepEqual(await sendMinutes(TODAY, MIDDAY_WINDOW), []);
	assert.deepEqual(await sendMinutes(TODAY, NIGHT_WINDOW), []);
	const late = subscribeDevice();
	assert.deepEqual(await sendMinutes(TODAY, [15 * 60, 20 * 60 - QUARTER]), []);
	assert.deepEqual(await sendMinutes(TOMORROW, [0, 6 * 60]), []);
	assert.deepEqual(payloadsTo(late), []);

	// A device that subscribes inside the window gets the reminder at the next run
	db.exec("DELETE FROM push_subscriptions");
	assert.deepEqual(
		await sendMinutes(TOMORROW, [
			MIDDAY_WINDOW[0],
			reminderSlot("midday", TOMORROW) + QUARTER,
		]),
		[],
	);
	const device = subscribeDevice();
	assert.deepEqual(
		await sendMinutes(TOMORROW, [
			reminderSlot("midday", TOMORROW) + 2 * QUARTER,
			MIDDAY_WINDOW[1],
		]),
		[reminderSlot("midday", TOMORROW) + 2 * QUARTER],
	);
	assert.equal(payloadsTo(device).length, 1);
});

test("limit: each notification goes out at most once a Jakarta day, even if the cron runs twice in that slot", async () => {
	addEntries(TODAY, ["paper"]);
	addEntries(TOMORROW, ["paper"]);
	const device = subscribeDevice();
	// One after another, then together
	await cronAt(await slotAt("midday", TODAY));
	await cronAt(await slotAt("midday", TODAY, QUARTER));
	await Promise.all([
		cronAt(await slotAt("midday", TODAY, 2 * QUARTER)),
		cronAt(await slotAt("midday", TODAY, 2 * QUARTER)),
	]);
	assert.equal(payloadsTo(device).length, 1);

	// Night is its own notification
	await Promise.all([
		cronAt(await slotAt("night", TODAY)),
		cronAt(await slotAt("night", TODAY)),
	]);
	await cronAt(await slotAt("night", TODAY, QUARTER));
	await cronAt(await slotAt("midday", TOMORROW));
	await cronAt(await slotAt("midday", TOMORROW, QUARTER));
	assert.deepEqual(
		payloadsTo(device).map((payload) => (payload as { kind: string }).kind),
		["midday", "night", "midday"],
	);
});

test("each reminder's line and time are picked from the date, so every device gets the same ones that day, and the next day differs", async () => {
	addEntries(TODAY, ["paper"]);
	addEntries(TOMORROW, ["paper"]);
	const devices = [subscribeDevice(), subscribeDevice()] as [Device, Device];
	const sent: Record<string, { minute: number; line: unknown }[]> = {};
	for (const date of [TODAY, TOMORROW]) {
		for (const [kind, window] of [
			["midday", MIDDAY_WINDOW],
			["night", NIGHT_WINDOW],
		] as const) {
			const before = payloadsTo(devices[0]).length;
			const minutes = await sendMinutes(date, window);
			assert.equal(minutes.length, 1, `${date} ${kind}`);
			const [first, second] = devices.map(
				(device) => payloadsTo(device).slice(before) as { line: unknown }[],
			);
			assert.deepEqual(
				first,
				second,
				`${date} ${kind} differs between devices`,
			);
			sent[kind] = [
				...(sent[kind] ?? []),
				{ minute: minutes[0] ?? -1, line: first?.[0]?.line },
			];
		}
	}
	for (const kind of ["midday", "night"]) {
		const [day, next] = sent[kind] ?? [];
		assert.notEqual(day?.minute, next?.minute, `${kind} time repeats`);
		assert.notEqual(day?.line, next?.line, `${kind} line repeats`);
	}
});

test("a Worker without VAPID keys sends nothing and logs why, and sends the day's notification once the keys are set", async () => {
	addEntries(TODAY, ["paper"]);
	subscribeDevice();
	await cronAt(await slotAt("midday", TODAY), {
		VAPID_PUBLIC_KEY: undefined,
		VAPID_PRIVATE_KEY: undefined,
	});
	assert.equal(pushService.requests.length, 0);
	const [line] = notifyLogs();
	assert.equal(line?.outcome, "skipped");
	assert.match(String(line?.reason), /VAPID/);
	// Late keys still send today
	assert.equal(
		db.prepare("SELECT COUNT(*) AS n FROM notification_sends").get()?.n,
		0,
	);
	await cronAt(await slotAt("midday", TODAY, QUARTER));
	assert.equal(pushService.requests.length, 1);
});

const pathOf = (device: Device) =>
	new URL(device.subscription.endpoint).pathname;
const endpointsKept = () =>
	db
		.prepare("SELECT endpoint FROM push_subscriptions ORDER BY id")
		.all()
		.map((row) => String(row.endpoint));

test("a push service answering 404 or 410 removes that subscription", async () => {
	addEntries(TODAY, ["paper"]);
	const [gone410, gone404, fine] = [
		subscribeDevice(),
		subscribeDevice(),
		subscribeDevice(),
	] as [Device, Device, Device];
	pushService.answers.set(pathOf(gone410), 410);
	pushService.answers.set(pathOf(gone404), 404);
	await cronAt(await slotAt("midday", TODAY));
	assert.deepEqual(endpointsKept(), [fine.subscription.endpoint]);
	assert.equal(payloadsTo(fine).length, 1);
	const [line] = notifyLogs();
	assert.equal(line?.removed, 2);
});

test("a push service that fails or times out keeps the subscription, and the other devices still get their push", async () => {
	addEntries(TODAY, ["paper"]);
	const [refusing, silent, fine] = [
		subscribeDevice(),
		subscribeDevice(),
		subscribeDevice(),
	] as [Device, Device, Device];
	pushService.answers.set(pathOf(refusing), 500);
	pushService.silent.add(pathOf(silent));
	await cronAt(await slotAt("midday", TODAY));
	assert.equal(endpointsKept().length, 3, "no subscription was removed");
	assert.equal(
		payloadsTo(fine).length,
		1,
		"the other device still got its push",
	);
	// Host, status and reason logged
	const [line] = notifyLogs();
	assert.deepEqual(line?.failed, [
		{ host: "web.push.apple.com", status: 500, reason: "Answered500" },
		{
			host: "web.push.apple.com",
			status: 0,
			reason: "the push couldn't be sent (AbortError)",
		},
	]);
	assert.equal(line?.delivered, 1);
	assert.equal(line?.removed, 0);
});

test("security: a push service's redirect is not followed", async () => {
	addEntries(TODAY, ["paper"]);
	const [redirecting, fine] = [subscribeDevice(), subscribeDevice()] as [
		Device,
		Device,
	];
	// Redirect to an answering address
	const elsewhere = "/wpush/elsewhere";
	pushService.redirects.set(pathOf(redirecting), elsewhere);
	await cronAt(await slotAt("midday", TODAY));
	assert.equal(
		pushService.requests.filter((request) => request.path === elsewhere).length,
		0,
		"the redirect was followed",
	);
	// Failed send keeps the subscription
	assert.equal(endpointsKept().length, 2);
	assert.equal(payloadsTo(fine).length, 1);
	const [line] = notifyLogs();
	assert.equal(line?.removed, 0);
	assert.deepEqual(line?.failed, [
		{ host: "web.push.apple.com", status: 302, reason: "" },
	]);
});

test("security: a stored subscription whose endpoint is on another host is refused with no request sent", async () => {
	addEntries(TODAY, ["paper"]);
	const fine = subscribeDevice();
	// Row planted past route check
	const planted = newDevice("https://example.org/wpush/planted");
	db.prepare(
		"INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)",
	).run(
		planted.subscription.endpoint,
		planted.subscription.p256dh,
		planted.subscription.auth,
	);
	await cronAt(await slotAt("midday", TODAY));
	assert.deepEqual(payloadsTo(planted), [], "the other host was sent a push");
	assert.equal(payloadsTo(fine).length, 1);
	const [line] = notifyLogs();
	assert.deepEqual(line?.failed, [
		{
			host: "unknown host",
			status: 0,
			reason: "endpoint is not on a known push service",
		},
	]);
});

// Free plan cost
test("limit: sending to 4 subscriptions stays under 20 ms of CPU and 50 subrequests", async () => {
	for (let n = 0; n < 4; n++) subscribeDevice();
	// Median of five runs
	const subrequests: string[] = [];
	vi.stubGlobal("fetch", async (url: string) => {
		subrequests.push(url);
		return new Response(null, { status: 201 });
	});
	const cpuTimes: number[] = [];
	for (let day = 1; day <= 6; day++) {
		const date = `2026-10-0${day}`;
		addEntries(date, ["paper", "paper", "news"]);
		const before = process.cpuUsage();
		await cronAt(await slotAt("midday", date), {
			PUSH_SERVICE_ORIGIN: undefined,
		});
		const used = process.cpuUsage(before);
		cpuTimes.push((used.user + used.system) / 1000);
	}
	vi.unstubAllGlobals();
	const median = cpuTimes.slice(1).sort((a, b) => a - b)[2] ?? Infinity;
	assert.equal(subrequests.length, 6 * 4);
	for (const line of notifyLogs()) {
		assert.equal(line.delivered, 4);
		assert.ok(4 + Number(line.queries) <= 50, `${line.queries} statements`);
	}
	assert.ok(median < 20, `${median} ms of CPU for 4 pushes`);
});

test("a run that finds zero subscribed devices releases the day's claim so a device added later still gets the notification", async () => {
	addEntries(TODAY, ["paper"]);
	await cronAt(await slotAt("midday", TODAY));
	assert.equal(notifyLogs()[0]?.outcome, "skipped");
	assert.equal(notifyLogs()[0]?.reason, "no devices");

	const device = subscribeDevice();
	await cronAt(await slotAt("midday", TODAY, QUARTER));
	assert.equal(notifyLogs()[1]?.delivered, 1);
	assert.equal(payloadsTo(device).length, 1);
});

test("a run where every push delivery fails with a server error releases the day's claim for the next retry", async () => {
	addEntries(TODAY, ["paper"]);
	const device = subscribeDevice();
	pushService.answers.set(pathOf(device), 500);
	await cronAt(await slotAt("midday", TODAY));
	assert.equal(notifyLogs()[0]?.delivered, 0);

	pushService.requests.length = 0;
	pushService.answers.delete(pathOf(device));
	await cronAt(await slotAt("midday", TODAY, QUARTER));
	assert.equal(notifyLogs()[1]?.delivered, 1);
	assert.equal(payloadsTo(device).length, 1);

	await cronAt(await slotAt("midday", TODAY, 2 * QUARTER));
	assert.equal(notifyLogs()[2]?.outcome, "skipped");
	assert.equal(notifyLogs()[2]?.reason, "already sent today");
	assert.equal(payloadsTo(device).length, 1);
});

// Reply notifications via ask
describe("a notification when Claude finishes a reply", () => {
	const ENTRY = "arxiv:2601.00001";
	const TITLE = "Steering vectors fail when concepts are spread out";
	const OWNER_COMMENT = "@Claude SECRET-OWNER-COMMENT what does this mean?";
	const REPLY_TEXT = "SECRET-CLAUDE-REPLY the stand-in's answer.";
	const MAX_PUSH_BYTES = 4096;
	let owner: OwnerWorker;
	let devices: Device[];

	beforeAll(async () => {
		owner = await startOwnerWorker();
	});
	afterAll(async () => {
		await owner.stop();
	});
	beforeEach(async () => {
		await emptyComments(owner.db);
		await owner.db.prepare("DELETE FROM push_subscriptions").run();
		owner.cloud.push.requests.length = 0;
		owner.cloud.anthropicAnswer = {
			kind: "text",
			pieces: [REPLY_TEXT],
			gate: null,
		};
		devices = [1, 2].map((n) =>
			newDevice(`https://web.push.apple.com/wpush/reply-device-${n}`),
		);
		for (const device of devices) {
			await owner.db
				.prepare(
					"INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?1, ?2, ?3)",
				)
				.bind(
					device.subscription.endpoint,
					device.subscription.p256dh,
					device.subscription.auth,
				)
				.run();
		}
	});

	async function askAbout(title: string, threadId = "thread-1") {
		const paper = { id: ENTRY, type: "paper", title: title, authors: [] };
		await owner.db
			.prepare(
				"INSERT OR REPLACE INTO entries (id, date, seq, json, updated) VALUES (?1, '2026-01-02', 1, ?2, '2026-11-05T01:00:00.000Z')",
			)
			.bind(ENTRY, JSON.stringify(paper))
			.run();
		await owner.db.batch([
			owner.db
				.prepare(
					"INSERT INTO threads (id, entry_id, field, passage, occurrence, created) VALUES (?1, ?2, NULL, NULL, 1, '2026-11-05T01:00:00.000Z')",
				)
				.bind(threadId, ENTRY),
			owner.db
				.prepare(
					"INSERT INTO comments (id, thread_id, text, created, edited, author) VALUES (?1, ?2, ?3, '2026-11-05T01:00:00.000Z', NULL, 'owner')",
				)
				.bind(`${threadId}-q`, threadId, OWNER_COMMENT),
		]);
		return postToSite(owner.cloud, ASK_PATH, {
			entryId: ENTRY,
			threadId: threadId,
		});
	}

	async function pushesTo(device: Device, count: number) {
		const path = new URL(device.subscription.endpoint).pathname;
		await vi.waitFor(() => {
			const sent = owner.cloud.push.requests.filter(
				(request) => request.path === path,
			);
			assert.equal(sent.length, count, `pushes to ${path}`);
		});
		return owner.cloud.push.requests
			.filter((request) => request.path === path)
			.map((request) => ({
				bytes: request.body.length,
				payload: device.decrypt(request.body) as Record<string, unknown>,
			}));
	}

	test("A saved Claude reply sends every subscription a notification naming the paper", async () => {
		await askAbout(TITLE);
		const saved = await owner.db
			.prepare("SELECT author FROM comments WHERE thread_id = 'thread-1'")
			.all();
		assert.deepEqual(
			saved.results.map((row) => (row as { author: string }).author),
			["owner", "claude"],
		);
		for (const device of devices) {
			const [only] = await pushesTo(device, 1);
			assert.equal(only?.payload.kind, "reply");
			assert.equal(only?.payload.line, `Claude replied on ${TITLE}`);
		}
	});

	test("A failed Claude reply sends every subscription a notification saying Claude couldn't answer", async () => {
		const failures: [string, AnthropicAnswer][] = [
			[
				"before any text",
				{
					kind: "error",
					status: 500,
					type: "api_error",
					message: "Internal error",
				},
			],
			["after some text", { kind: "cut", pieces: ["Half an ans"], gate: null }],
		];
		let sent = 0;
		for (const [what, answer] of failures) {
			owner.cloud.anthropicAnswer = answer;
			await emptyComments(owner.db);
			await askAbout(TITLE);
			sent += 1;
			for (const device of devices) {
				const pushes = await pushesTo(device, sent);
				assert.equal(
					pushes.at(-1)?.payload.line,
					`Claude couldn't answer on ${TITLE}`,
					what,
				);
			}
		}
		const saved = await owner.db
			.prepare("SELECT author FROM comments WHERE author = 'claude'")
			.all();
		assert.equal(saved.results.length, 0, "no reply was saved");
	});

	test('"replied" is sent only when the reply was saved', async () => {
		const unsaved: [string, string][] = [
			["the question was deleted", "DELETE FROM comments"],
			[
				"the question already has a reply",
				"INSERT INTO comments (id, thread_id, text, created, author, answers) " +
					"VALUES ('r1', 'thread-1', 'an earlier reply', '2026-11-05T01:00:00.000Z', 'claude', 'thread-1-q')",
			],
		];
		for (const [what, change] of unsaved) {
			await emptyComments(owner.db);
			owner.cloud.push.requests.length = 0;
			const gate = makeGate(1);
			owner.cloud.anthropicAnswer = {
				kind: "text",
				pieces: ["Half. ", REPLY_TEXT],
				gate: gate,
			};
			const asked = askAbout(TITLE);
			await gate.reached;
			await owner.db.prepare(change).run();
			gate.release();
			await asked;
			// A later push proves the silence
			await emptyComments(owner.db);
			owner.cloud.anthropicAnswer = {
				kind: "text",
				pieces: [REPLY_TEXT],
				gate: null,
			};
			await askAbout("The next paper", "thread-2");
			for (const device of devices) {
				const pushes = await pushesTo(device, 1);
				assert.deepEqual(
					pushes.map((push) => push.payload.line),
					["Claude replied on The next paper"],
					what,
				);
			}
		}
	});

	test("A reply notification holds the paper's id and title, and no comment text", async () => {
		await askAbout(TITLE);
		for (const device of devices) {
			const [only] = await pushesTo(device, 1);
			assert.deepEqual(Object.keys(only?.payload ?? {}).sort(), [
				"entryId",
				"kind",
				"line",
			]);
			assert.equal(only?.payload.entryId, ENTRY);
			assert.ok(String(only?.payload.line).includes(TITLE));
			const text = JSON.stringify(only?.payload);
			assert.ok(!text.includes("SECRET-OWNER-COMMENT"), text);
			assert.ok(!text.includes("SECRET-CLAUDE-REPLY"), text);
		}
	});

	test("A paper title in a reply notification is cut to fit the push size limit", async () => {
		const title = `Long ${"title ".repeat(2000)}end`;
		await askAbout(title);
		for (const device of devices) {
			const [only] = await pushesTo(device, 1);
			const line = String(only?.payload.line);
			assert.ok(line.startsWith("Claude replied on Long title"), line);
			assert.ok(line.endsWith("…"), line);
			assert.ok(line.length < title.length / 10, "the title was cut");
			assert.ok((only?.bytes ?? Infinity) <= MAX_PUSH_BYTES, `${only?.bytes}`);
		}
	});
});
