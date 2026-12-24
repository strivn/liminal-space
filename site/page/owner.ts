import { isJsonObject } from "../../shared/narrow.ts";
import { fetchJson } from "./data.ts";
import { announce } from "./dom.ts";
import {
	feedbackOf,
	readStateOf,
	standoutsOf,
	tagsOf,
	takeawaysOf,
} from "./state.ts";
import type { AllComments, OwnerData } from "./types.ts";

export const OWNER_API = "../api/owner/";
export const UNREACHABLE = "couldn't reach the site";
const NOTICE_MS = 5000;

export const SIGNED_IN_AGAIN = "liminal-signed-in-again";

export function signInAgainOnce(storage: Storage, here: Location): boolean {
	try {
		if (storage.getItem(SIGNED_IN_AGAIN) !== null) return false;
		storage.setItem(SIGNED_IN_AGAIN, "1");
	} catch {
		return false;
	}
	const logout = new URL("/cdn-cgi/access/logout", here.origin);
	logout.searchParams.set("returnTo", here.href);
	here.assign(logout.href);
	return true;
}

export async function loadOwnerState(): Promise<OwnerData | "refused" | null> {
	const answer = await fetchJson(`${OWNER_API}state`);
	if (answer.status === 403) return "refused";
	const json = answer.json;
	if (answer.status !== 200 || !isJsonObject(json)) return null;
	if (
		!isJsonObject(json.read) ||
		!isJsonObject(json.tags) ||
		!isJsonObject(json.comments) ||
		!isJsonObject(json.feedback) ||
		!isJsonObject(json.takeaways)
	)
		return null;
	// Prototype-free, so __proto__ is safe
	const comments: AllComments = Object.create(null);
	for (const entryId of Object.keys(json.comments)) {
		comments[entryId] = json.comments[entryId];
	}
	return {
		read: readStateOf(json.read),
		tags: tagsOf(json.tags),
		comments: comments,
		feedback: feedbackOf(json.feedback),
		takeaways: takeawaysOf(json.takeaways),
		standouts: standoutsOf(json.standouts),
	};
}

export async function postChange(route: string, body: string) {
	try {
		return await fetch(`${OWNER_API}${route}`, {
			method: "POST",
			headers: { "X-Liminal": "1", "Content-Type": "application/json" },
			body: body,
		});
	} catch {
		return null;
	}
}

export type OwnerRoute =
	"read" | "tags" | "feedback" | "comments" | "takeaways" | "standouts";
export type Sender = {
	send: (
		route: OwnerRoute,
		entryId: string,
		change: object,
	) => Promise<boolean>;
	pending: (route: OwnerRoute, entryId: string) => boolean;
	moves: () => number;
};

export function createSender(): Sender {
	const queues = new Map<string, Promise<boolean>>();
	const waiting = new Map<string, number>(); // key: route and entry id
	let moved = 0;

	function send(route: OwnerRoute, entryId: string, change: object) {
		const body = JSON.stringify(change);
		const key = `${route} ${entryId}`;
		waiting.set(key, (waiting.get(key) || 0) + 1);
		moved += 1;
		const before = queues.get(entryId) || Promise.resolve(true);
		const sent = before
			.then(() => postChange(route, body))
			.then((response) => {
				moved += 1;
				const left = (waiting.get(key) || 1) - 1;
				if (left === 0) waiting.delete(key);
				else waiting.set(key, left);
				if (queues.get(entryId) === sent) queues.delete(entryId);
				return response !== null && response.status === 200;
			});
		queues.set(entryId, sent);
		return sent;
	}

	function pending(route: OwnerRoute, entryId: string) {
		return waiting.has(`${route} ${entryId}`);
	}

	function moves() {
		return moved;
	}

	return { send: send, pending: pending, moves: moves };
}

export function sendOrRollBack(
	sender: Sender,
	route: OwnerRoute,
	entryId: string,
	change: object,
	steps: {
		stored: () => void;
		superseded: () => boolean;
		rollBack: () => void;
	},
	notice: (text: string) => void,
	label: string,
): void {
	sender
		.send(route, entryId, change)
		.then((stored) => {
			if (stored) {
				steps.stored();
				return;
			}
			if (!steps.superseded()) steps.rollBack();
			notice(`Not saved: ${UNREACHABLE}`);
		})
		.catch((error) => console.error(label, error));
}

export function notice(text: string): void {
	announce(text, "notice", NOTICE_MS);
}

export function createStateRefresh(
	sender: Sender,
	show: (fresh: OwnerData) => void,
): () => Promise<boolean> {
	async function refreshState(): Promise<boolean> {
		const movesBefore = sender.moves();
		const fresh = await loadOwnerState();
		if (fresh === null || fresh === "refused") {
			console.warn("The saved state couldn't be read again");
			return false;
		}
		if (sender.moves() !== movesBefore) {
			return refreshState();
		}
		show(fresh);
		return true;
	}
	return refreshState;
}

let unsavedChecks: (() => boolean)[] = [];
let leaving = false;
const holdsUnsavedText = () => unsavedChecks.some((check) => check());

export function askBeforeLeaving(holdsUnsaved: (() => boolean)[]): void {
	unsavedChecks = holdsUnsaved;
	leaving = false;
	window.addEventListener("beforeunload", (event) => {
		if (!leaving && holdsUnsavedText()) event.preventDefault();
	});
}

// iOS asks nothing on reload
export function reloadPage(): void {
	if (holdsUnsavedText()) {
		if (!window.confirm("Reload and lose what isn't saved?")) return;
		leaving = true;
	}
	window.location.reload();
}

export function refreshOnReturn(refreshState: () => Promise<boolean>): void {
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState !== "visible") return;
		refreshState().catch((error) =>
			console.error("The saved state not shown:", error),
		);
	});
}
