import { isJsonObject } from "../../shared/narrow.ts";
import { fetchJson } from "./data.ts";
import { announce, el, hold, NOTICE_MS, release } from "./dom.ts";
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
export const SIGNED_OUT = "your sign-in ended";

// Why a save failed
type Failure = typeof UNREACHABLE | typeof SIGNED_OUT;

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
			// Access redirects ended sign-ins
			redirect: "manual",
		});
	} catch {
		return null;
	}
}

export function failureOf(response: Response | null): Failure | null {
	if (response === null) return UNREACHABLE;
	if (response.type === "opaqueredirect" || response.status === 403)
		return SIGNED_OUT;
	return response.status === 200 ? null : UNREACHABLE;
}

export type OwnerRoute =
	"read" | "tags" | "feedback" | "comments" | "takeaways" | "standouts";
export type Sender = {
	send: (
		route: OwnerRoute,
		entryId: string,
		change: object,
	) => Promise<Failure | null>;
	pending: (route: OwnerRoute, entryId: string) => boolean;
	moves: () => number;
};

// Nothing saves while blocked
export function createSender(blocked: () => boolean = () => false): Sender {
	const queues = new Map<string, Promise<Failure | null>>();
	const waiting = new Map<string, number>(); // key: route and entry id
	let moved = 0;

	function send(route: OwnerRoute, entryId: string, change: object) {
		if (blocked()) return Promise.resolve<Failure | null>(UNREACHABLE);
		const body = JSON.stringify(change);
		const key = `${route} ${entryId}`;
		waiting.set(key, (waiting.get(key) || 0) + 1);
		moved += 1;
		const before = queues.get(entryId) || Promise.resolve(null);
		const sent = before
			.then(() => postChange(route, body))
			.then((response) => {
				moved += 1;
				const left = (waiting.get(key) || 1) - 1;
				if (left === 0) waiting.delete(key);
				else waiting.set(key, left);
				if (queues.get(entryId) === sent) queues.delete(entryId);
				const failure = failureOf(response);
				// Saving works, so signed in
				if (failure === null) release();
				return failure;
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
		.then((failure) => {
			if (failure === null) {
				steps.stored();
				return;
			}
			if (!steps.superseded()) steps.rollBack();
			notice(`Not saved: ${failure}`);
		})
		.catch((error) => console.error(label, error));
}

export function needsSignIn(text: string): boolean {
	return text.endsWith(SIGNED_OUT);
}

export function notice(text: string): void {
	if (needsSignIn(text)) hold(text, reloadButton());
	else announce(text, "notice", NOTICE_MS);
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
export const holdsUnsavedText = () => unsavedChecks.some((check) => check());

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

export function reloadButton(): HTMLButtonElement {
	const button = el(
		"button",
		{ type: "button", class: "comment-action" },
		"Reload",
	);
	button.addEventListener("click", reloadPage);
	return button;
}

export function refreshOnReturn(refreshState: () => Promise<boolean>): void {
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState !== "visible") return;
		refreshState().catch((error) =>
			console.error("The saved state not shown:", error),
		);
	});
}
