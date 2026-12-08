import { buildPushPayload, type VapidKeys } from "@block65/webcrypto-web-push";
import { isJsonObject } from "../../shared/narrow.ts";
import {
	type NotifyKind,
	type NotifyPayload,
	REPLY_TEXT,
	type ReplyOutcome,
	type ReplyPayload,
} from "../../shared/notify-protocol.ts";
import type {
	PushKeyAnswer,
	PushSubscriptionChange,
} from "../../shared/owner-protocol.ts";
import { countOne, type QueryCost, runBatch } from "./d1.ts";
import type { Env } from "./env.ts";

export const DIGEST_LINES: string[] = [
	"Fresh papers are in. They won't read themselves, sadly.",
	"The scout was up before you. No pressure.",
	"Today's research has arrived, still warm.",
	"New papers. Your coffee and your conscience can split the job.",
	"The digest is here, looking at you expectantly.",
	"Another morning, another stack of things smarter than us.",
	"Papers delivered. Pretending you didn't see this is also an option.",
	"The scout brought gifts. Mostly PDFs.",
	"Your reading list grew overnight. As it does.",
	"Good morning. The abstracts have been waiting since dawn.",
];
export const REMINDER_LINES: string[] = [
	"Not one abstract today. Bold strategy.",
	"Your papers are starting to feel ignored.",
	"The streak is watching. Quietly. Judging.",
	"One abstract. That's all it asks.",
	"Today's papers are still unread, in case you were wondering.",
	"The heatmap has a blank square with your name on it.",
	"Even skimming counts. Just saying.",
	"The research didn't read itself. We checked.",
	"Five minutes, one abstract, eternal smugness.",
	"Tonight's square is still empty. No crown for that.",
];

export const MIDDAY_LINES: string[] = [
	"Hey, I thought you wanted to read Liminal Space every morning?",
	"Half the day is gone and you have read zero papers. Did the morning papers scare you?",
	"You said you wanted to break into AI research. Zero papers by now is a strange way to start.",
	"Today's papers arrived hours ago. They are still waiting, and so is your research career.",
	"You have had all morning to open one paper. Whatever excuse you are using, drop it and read the abstract.",
	"Lunch is over and your reading count is still zero. Do not confuse thinking about research with doing it.",
	"The field moves while you delay. Pick one paper from this morning and read the first page.",
	"Still zero papers today. You are not too busy; you are just avoiding the hard part.",
	"I thought you wanted to be in the room with real researchers. Start by reading what they wrote.",
	"You asked for a curated list of papers, not a museum you never visit. Open one.",
	"One paper takes twenty minutes. You have spent longer than that deciding not to start.",
	"It is already afternoon. If you skip reading today, at least admit you chose something else.",
];
export const NIGHT_LINES: string[] = [
	"Hey, I thought you wanted to break into research. If you don't even read one abstract a day, what's the plan?",
	"Last call for today. Either open one paper now, or accept that today was a zero.",
	"You had all day to read one paper. If you cannot manage one, rethink how badly you want this.",
	"Almost bedtime and zero papers read. Nobody breaks into AI research on intentions alone.",
	"The day is almost over and you skipped every paper on your list. Read one before midnight, or own the miss.",
	"You are about to let a whole day pass without learning anything new. Open one paper before you sleep.",
	"Another day where you wanted the result without doing the reading. Prove me wrong tonight.",
	"Still nothing read today. At this rate you are collecting unread papers like souvenirs.",
	"Tonight is your last chance to save today. Ten minutes on one paper beats a clean zero.",
	"You told yourself you would read later. Later is now, and the list is still untouched.",
	"Do not go to sleep with zero papers read and a head full of excuses. Pick one and read it.",
	"Stop pretending you will catch up tomorrow. Tomorrow brings ten more.",
];

export type ReminderKind = "midday" | "night";

// Minutes after Jakarta midnight
export function reminderSlot(kind: ReminderKind, date: string): number {
	throw new Error(`not built: ${kind} ${date}`);
}

const MAX_SUBSCRIPTIONS = 4;
const MAX_ENDPOINT_CHARS = 2048;
const P256DH_PATTERN = /^[A-Za-z0-9_-]{87}$/;
const AUTH_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const PUSH_HOST = "fcm.googleapis.com";
const PUSH_DOMAINS = [
	".push.apple.com",
	".push.services.mozilla.com",
	".notify.windows.com",
];

function isPushEndpoint(endpoint: string): boolean {
	if (
		endpoint.length > MAX_ENDPOINT_CHARS ||
		[...endpoint].some((char) => char <= " " || char === "\u007f")
	) {
		return false;
	}
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}
	if (
		url.protocol !== "https:" ||
		url.username !== "" ||
		url.password !== "" ||
		url.port !== ""
	) {
		return false;
	}
	return (
		url.hostname === PUSH_HOST ||
		PUSH_DOMAINS.some((domain) => url.hostname.endsWith(domain))
	);
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function lineOfDay(kind: NotifyKind, date: string): string {
	let lines = REMINDER_LINES;
	if (kind === "digest") {
		lines = DIGEST_LINES;
	}
	const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
	const line = lines[day % lines.length];
	if (line === undefined) {
		throw new Error(`"${date}" is not a date`);
	}
	return line;
}

export function answerPushKey(env: Env): Response {
	if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
		return new Response("notifications are not set up", { status: 503 });
	}
	const answer: PushKeyAnswer = { publicKey: env.VAPID_PUBLIC_KEY };
	return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
}

function refuseSubscription(reason: string): Response {
	return new Response(reason, { status: 400 });
}

function subscriptionOf(body: unknown): PushSubscriptionChange | string {
	if (
		!isJsonObject(body) ||
		typeof body.endpoint !== "string" ||
		!isJsonObject(body.keys) ||
		typeof body.keys.p256dh !== "string" ||
		typeof body.keys.auth !== "string"
	) {
		return "body is not a push subscription";
	}
	if (!isPushEndpoint(body.endpoint)) {
		return "endpoint is not on a known push service";
	}
	if (
		!P256DH_PATTERN.test(body.keys.p256dh) ||
		!AUTH_PATTERN.test(body.keys.auth)
	) {
		return "keys are not a push subscription's";
	}
	return {
		endpoint: body.endpoint,
		keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
	};
}

export async function savePushSubscription(
	body: unknown,
	env: Env,
): Promise<Response> {
	const subscription = subscriptionOf(body);
	if (typeof subscription === "string") {
		return refuseSubscription(subscription);
	}
	await env.DB.batch([
		env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(
			subscription.endpoint,
		),
		env.DB.prepare(
			"INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)",
		).bind(
			subscription.endpoint,
			subscription.keys.p256dh,
			subscription.keys.auth,
		),
		env.DB.prepare(
			"DELETE FROM push_subscriptions WHERE id NOT IN (SELECT id FROM push_subscriptions ORDER BY id DESC LIMIT ?)",
		).bind(MAX_SUBSCRIPTIONS),
	]);
	return new Response(null, { status: 204 });
}

const DIGEST_HOUR = 8;
const REMINDER_HOUR = 20;
const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1000;
const PUSH_TIMEOUT_MS = 5000;
const PUSH_TTL_SECONDS = 4 * 60 * 60;
const MAX_REASON_CHARS = 200;
const MAX_REPLY_TITLE_CHARS = 120;

type Subscription = { endpoint: string; p256dh: string; auth: string };
type Delivery = { host: string; status: number; reason: string; gone: boolean };

function numberIn(row: Record<string, unknown> | undefined, name: string) {
	return Number(row?.[name] ?? 0);
}

function pushTarget(endpoint: string, env: Env): string {
	if (!env.PUSH_SERVICE_ORIGIN) {
		return endpoint;
	}
	const url = new URL(endpoint);
	return `${env.PUSH_SERVICE_ORIGIN}${url.pathname}${url.search}`;
}

async function sendTo(
	subscription: Subscription,
	payload: NotifyPayload | ReplyPayload,
	vapid: VapidKeys,
	env: Env,
): Promise<Delivery> {
	const delivery: Delivery = {
		host: "unknown host",
		status: 0,
		reason: "",
		gone: false,
	};
	if (!isPushEndpoint(subscription.endpoint)) {
		delivery.reason = "endpoint is not on a known push service";
		return delivery;
	}
	delivery.host = new URL(subscription.endpoint).hostname;
	const timer = new AbortController();
	let timeoutMs = PUSH_TIMEOUT_MS;
	const configured = Number(env.PUSH_TIMEOUT_MS);
	if (Number.isFinite(configured) && configured > 0) {
		timeoutMs = configured;
	}
	const timeout = setTimeout(() => timer.abort(), timeoutMs);
	try {
		const request = await buildPushPayload(
			{ data: payload, options: { ttl: PUSH_TTL_SECONDS } },
			{
				endpoint: subscription.endpoint,
				expirationTime: null,
				keys: { p256dh: subscription.p256dh, auth: subscription.auth },
			},
			vapid,
		);
		const response = await fetch(pushTarget(subscription.endpoint, env), {
			...request,
			redirect: "manual",
			signal: timer.signal,
		});
		delivery.status = response.status;
		const text = (await response.text()).slice(0, MAX_REASON_CHARS);
		delivery.reason = text;
		try {
			const parsed: unknown = JSON.parse(text);
			if (isJsonObject(parsed) && typeof parsed.reason === "string") {
				delivery.reason = parsed.reason;
			}
		} catch {
			// Not JSON: keep the text
		}
		delivery.gone = response.status === 404 || response.status === 410;
	} catch (error) {
		delivery.reason = "the push couldn't be sent";
		if (error instanceof Error) {
			delivery.reason += ` (${error.name})`;
		}
	} finally {
		clearTimeout(timeout);
	}
	return delivery;
}

type NotifyLog = {
	notify: NotifyKind;
	date: string;
	outcome: "sent" | "skipped";
	reason?: string;
	devices: number;
	delivered: number;
	removed: number;
	failed: { host: string; status: number; reason: string }[];
	queries: number;
	rowsRead: number;
	rowsWritten: number;
};

function skipReason(
	kind: NotifyKind,
	sent: number,
	today: { entries: number; papers: number },
	readToday: number,
): string | null {
	if (sent > 0) {
		return "already sent today";
	}
	if (kind === "digest" && today.entries === 0) {
		return "no digest today";
	}
	if (kind === "reminder" && today.papers === 0) {
		return "no papers today";
	}
	if (kind === "reminder" && readToday > 0) {
		return "a paper was read today";
	}
	return null;
}

export async function runNotifications(now: Date, env: Env): Promise<void> {
	const jakarta = new Date(now.getTime() + JAKARTA_OFFSET_MS);
	const date = jakarta.toISOString().slice(0, 10);
	let kind: NotifyKind;
	if (jakarta.getUTCHours() === DIGEST_HOUR) {
		kind = "digest";
	} else if (jakarta.getUTCHours() === REMINDER_HOUR) {
		kind = "reminder";
	} else {
		return;
	}
	const log: NotifyLog = {
		notify: kind,
		date: date,
		outcome: "skipped",
		devices: 0,
		delivered: 0,
		removed: 0,
		failed: [],
		queries: 0,
		rowsRead: 0,
		rowsWritten: 0,
	};
	const count = (cost: QueryCost) => {
		log.queries += 1;
		log.rowsRead += cost.rowsRead;
		log.rowsWritten += cost.rowsWritten;
	};
	try {
		await sendNotification(kind, date, env, log, count);
	} finally {
		console.log(JSON.stringify(log));
	}
}

async function sendNotification(
	kind: NotifyKind,
	date: string,
	env: Env,
	log: NotifyLog,
	count: (cost: QueryCost) => void,
) {
	if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
		log.reason = "no VAPID keys";
		return;
	}
	const [sentAnswer, todayAnswer, readAnswer] = await runBatch(
		env.DB,
		[
			env.DB.prepare(
				"SELECT COUNT(*) AS sent FROM notification_sends WHERE kind = ? AND date = ?",
			).bind(kind, date),
			env.DB.prepare(
				"SELECT COUNT(*) AS entries, " +
					"COALESCE(SUM(json_extract(e.json, '$.type') = 'paper'), 0) AS papers, " +
					"COALESCE(SUM(json_extract(e.json, '$.type') = 'paper' AND r.entry_id IS NULL), 0) AS unread " +
					"FROM entries e LEFT JOIN read_state r ON r.entry_id = e.id WHERE e.date = ?",
			).bind(date),
			env.DB.prepare(
				"SELECT COUNT(*) AS read FROM read_state r JOIN entries e ON e.id = r.entry_id " +
					"WHERE r.date = ? AND json_extract(e.json, '$.type') = 'paper'",
			).bind(date),
		],
		count,
	);
	const today = {
		entries: numberIn(todayAnswer?.results[0], "entries"),
		papers: numberIn(todayAnswer?.results[0], "papers"),
	};
	const unread = numberIn(todayAnswer?.results[0], "unread");
	const skip = skipReason(
		kind,
		numberIn(sentAnswer?.results[0], "sent"),
		today,
		numberIn(readAnswer?.results[0], "read"),
	);
	if (skip !== null) {
		log.reason = skip;
		return;
	}

	const [claim, subscribed] = await runBatch<Subscription>(
		env.DB,
		[
			env.DB.prepare(
				"INSERT OR IGNORE INTO notification_sends (kind, date) VALUES (?, ?)",
			).bind(kind, date),
			env.DB.prepare(
				"SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY id",
			),
		],
		count,
	);
	if (claim?.meta.changes === 0) {
		log.reason = "already sent today";
		return;
	}
	const releaseClaim = () =>
		env.DB.prepare(
			"DELETE FROM notification_sends WHERE kind = ? AND date = ?",
		).bind(kind, date);
	const devices = subscribed?.results ?? [];
	log.devices = devices.length;
	if (devices.length === 0) {
		await countOne(releaseClaim().run(), count);
		log.reason = "no devices";
		return;
	}

	const payload: NotifyPayload = {
		kind: kind,
		line: lineOfDay(kind, date),
		badge: unread,
	};
	const vapid: VapidKeys = {
		subject: env.SITE_ORIGIN,
		publicKey: env.VAPID_PUBLIC_KEY,
		privateKey: env.VAPID_PRIVATE_KEY,
	};
	const deliveries = await Promise.all(
		devices.map((device) => sendTo(device, payload, vapid, env)),
	);
	log.outcome = "sent";
	const gone: D1PreparedStatement[] = [];
	for (const [index, delivery] of deliveries.entries()) {
		if (delivery.status >= 200 && delivery.status < 300) {
			log.delivered += 1;
			continue;
		}
		log.failed.push({
			host: delivery.host,
			status: delivery.status,
			reason: delivery.reason,
		});
		const device = devices[index];
		if (delivery.gone && device !== undefined) {
			gone.push(
				env.DB.prepare(
					"DELETE FROM push_subscriptions WHERE endpoint = ?",
				).bind(device.endpoint),
			);
		}
	}
	log.removed = gone.length;
	const cleanup = [...gone];
	if (log.delivered === 0) {
		cleanup.push(releaseClaim());
	}
	if (cleanup.length > 0) {
		await runBatch(env.DB, cleanup, count);
	}
}

function replyLine(title: string, outcome: ReplyOutcome): string {
	const letters = [...title];
	let shown = title;
	if (letters.length > MAX_REPLY_TITLE_CHARS) {
		shown = `${letters.slice(0, MAX_REPLY_TITLE_CHARS).join("").trimEnd()}…`;
	}
	return `${REPLY_TEXT[outcome]} ${shown}`;
}

export async function notifyReply(
	env: Env,
	entry: { id: string; title: string },
	outcome: ReplyOutcome,
): Promise<void> {
	if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
		return;
	}
	const subscribed = await env.DB.prepare(
		"SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY id",
	).all<Subscription>();
	const devices = subscribed.results;
	const payload: ReplyPayload = {
		kind: "reply",
		line: replyLine(entry.title, outcome),
		entryId: entry.id,
	};
	const vapid: VapidKeys = {
		subject: env.SITE_ORIGIN,
		publicKey: env.VAPID_PUBLIC_KEY,
		privateKey: env.VAPID_PRIVATE_KEY,
	};
	const deliveries = await Promise.all(
		devices.map((device) => sendTo(device, payload, vapid, env)),
	);
	const gone: D1PreparedStatement[] = [];
	for (const [index, delivery] of deliveries.entries()) {
		const device = devices[index];
		if (delivery.gone && device !== undefined) {
			gone.push(
				env.DB.prepare(
					"DELETE FROM push_subscriptions WHERE endpoint = ?",
				).bind(device.endpoint),
			);
		}
	}
	if (gone.length > 0) {
		await env.DB.batch(gone);
	}
}
