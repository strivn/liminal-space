// Asks Claude about a thread

import { ASK_MESSAGES, openQuestion } from "../../../shared/owner-protocol.ts";
import { askClaude } from "../claude-ask.ts";
import type { Ask, CommentStore } from "../comment-board.ts";
import { usableThreads } from "../comments.ts";
import { el, status } from "../dom.ts";
import { loadOwnerState, reloadButton } from "../owner.ts";
import type { AllComments, Thread } from "../types.ts";
import { linkAddresses, typeset } from "../typeset.ts";
import { foldButton } from "./cards.ts";

const ANSWER_CHECK_MS = 3000;
const MAX_FAILED_CHECKS = 50;

function threadsIn(comments: AllComments): Thread[] {
	return Object.values(comments).flatMap(usableThreads);
}

type AsksNeeds = {
	store: CommentStore;
	drawEntry: (entryId: string) => void;
	unsaved: (commentId: string) => boolean;
	readAgain: () => Promise<boolean>;
	notice: (text: string) => void;
	replyBox: (
		boxClass: string,
		text: string,
	) => HTMLParagraphElement | HTMLDivElement;
};

export function createAsks(needs: AsksNeeds): {
	answering: () => boolean;
	askAbout: (entryId: string, threadId: string) => Promise<void>;
	askOf: (thread: Thread) => Ask | null;
	fillAsk: (
		node: HTMLElement,
		entryId: string,
		threadId: string,
		ask: Ask,
	) => void;
	settle: (fresh: AllComments) => void;
	watch: () => void;
} {
	const store = needs.store;
	const drawEntry = needs.drawEntry;
	const unsaved = needs.unsaved;
	const readAgain = needs.readAgain;
	const notice = needs.notice;
	const replyBox = needs.replyBox;

	async function askAbout(entryId: string, threadId: string) {
		const outcome = await askClaude(entryId, threadId, (soFar) => {
			const ask = store.asks.get(threadId);
			if (ask === undefined || ask.kind !== "answering") return;
			ask.text = soFar;
			showAsk(entryId, threadId);
		});
		if (!outcome.ok) {
			const { refusal } = outcome;
			if (refusal === "broke" || refusal === "answering") {
				store.asks.set(threadId, {
					kind: "awaiting",
					text: outcome.refusal === "broke" ? outcome.text : "",
					broke: refusal === "broke",
				});
			} else {
				store.asks.set(threadId, { kind: "refused", refusal: refusal });
			}
			if (refusal === "signedOut") notice(ASK_MESSAGES.signedOut);
			drawEntry(entryId);
			watch();
			return;
		}
		// Streamed reply stays drawn
		store.asks.set(threadId, {
			kind: "answering",
			text: outcome.text,
			done: true,
		});
		const read = await readAgain();
		if (read) {
			store.asks.delete(threadId);
		} else {
			notice("Claude's reply is saved. Reload the page to see it there.");
		}
		drawEntry(entryId);
	}

	function retryAsk(entryId: string, threadId: string) {
		store.asks.set(threadId, { kind: "answering", text: "", done: false });
		drawEntry(entryId);
		askAbout(entryId, threadId).catch((error) =>
			console.error("Claude's answer not drawn:", error),
		);
	}

	// Threads the site may answer
	function waiting(): string[] {
		return threadsIn(store.memory)
			.filter((thread) => {
				const ask = store.asks.get(thread.id);
				if (ask === undefined) return thread.answering === true;
				return ask.kind === "awaiting";
			})
			.map((thread) => thread.id);
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	let failedChecks = 0;

	// Redraw only once one ends
	async function check() {
		const ids = waiting();
		const fresh = await loadOwnerState();
		if (fresh === null || fresh === "refused") {
			failedChecks += 1;
			return;
		}
		failedChecks = 0;
		const busy = new Set(
			threadsIn(fresh.comments)
				.filter((thread) => thread.answering)
				.map((thread) => thread.id),
		);
		if (ids.some((id) => !busy.has(id))) await readAgain();
	}

	function watch() {
		if (timer !== undefined || failedChecks >= MAX_FAILED_CHECKS) return;
		if (waiting().length === 0) return;
		timer = setTimeout(() => {
			check()
				.catch((error) => console.error("Claude's answer not read:", error))
				.finally(() => {
					timer = undefined;
					watch();
				});
		}, ANSWER_CHECK_MS);
	}

	// Apply what the site says
	function settle(fresh: AllComments) {
		failedChecks = 0;
		const threads = new Map(
			threadsIn(fresh).map((thread) => [thread.id, thread]),
		);
		for (const thread of threadsIn(store.memory)) {
			thread.answering = threads.get(thread.id)?.answering === true;
		}
		for (const [threadId, ask] of store.asks) {
			if (ask.kind !== "awaiting") continue;
			const thread = threads.get(threadId);
			if (thread?.answering) continue;
			if (thread === undefined || openQuestion(thread.comments) === null) {
				store.asks.delete(threadId);
			} else {
				store.asks.set(threadId, {
					kind: "refused",
					refusal: "failed",
					text: ask.text,
				});
			}
		}
	}

	function askOf(thread: Thread): Ask | null {
		const known = store.asks.get(thread.id);
		const answering: Ask = { kind: "answering", text: "", done: false };
		const question = openQuestion(thread.comments);
		if (question === null) {
			if (known === undefined) return thread.answering ? answering : null;
			if (known.kind === "awaiting") return known;
			return known.kind === "answering" && !known.done ? known : null;
		}
		if (known !== undefined) return known;
		if (thread.answering) return answering;
		if (unsaved(question.id)) return null;
		return { kind: "refused", refusal: "failed" };
	}

	function fillAsk(
		node: HTMLElement,
		entryId: string,
		threadId: string,
		ask: Ask,
	) {
		node.replaceChildren();
		if (ask.kind === "refused") {
			if (ask.text) appendReply(node, threadId, ask.text, true);
			const note = status("warning", ASK_MESSAGES[ask.refusal]);
			note.classList.add("comment-ask__note");
			node.append(note);
			if (ask.refusal === "failed") {
				const retry = el(
					"button",
					{ type: "button", class: "comment-action" },
					"Retry",
				);
				retry.addEventListener("click", () => retryAsk(entryId, threadId));
				node.append(el("div", { class: "comment__actions" }, retry));
			}
			if (ask.refusal === "signedOut")
				node.append(el("div", { class: "comment__actions" }, reloadButton()));
			return;
		}
		if (ask.kind === "awaiting" && ask.broke) {
			appendReply(node, threadId, ask.text, true);
			const note = status("warning", ASK_MESSAGES.broke);
			note.classList.add("comment-ask__note");
			node.append(note);
			return;
		}
		const done = ask.kind === "answering" && ask.done;
		if (!done) {
			node.append(
				el("p", { class: "comment-ask__note" }, ASK_MESSAGES.answering),
			);
		}
		appendReply(node, threadId, ask.text, done);
	}

	function appendReply(
		node: HTMLElement,
		threadId: string,
		text: string,
		whole: boolean,
	) {
		if (text === "") return;
		// Typeset only settled text
		const reply = replyBox("comment-ask__text", text);
		if (whole) {
			typeset(reply);
			linkAddresses(reply);
		}
		node.append(
			reply,
			el(
				"div",
				{ class: "comment__actions" },
				foldButton(store.unfolded, reply, threadId),
			),
		);
	}

	function showAsk(entryId: string, threadId: string) {
		const ask = store.asks.get(threadId);
		const nodes = document.querySelectorAll(
			`.comment-ask[data-thread="${CSS.escape(threadId)}"]`,
		);
		if (ask === undefined || nodes.length === 0) {
			drawEntry(entryId);
			return;
		}
		for (const node of nodes) {
			if (node instanceof HTMLElement) fillAsk(node, entryId, threadId, ask);
		}
	}

	function answering(): boolean {
		return (
			waiting().length > 0 ||
			[...store.asks.values()].some(
				(ask) => ask.kind === "answering" && !ask.done,
			)
		);
	}

	return {
		answering: answering,
		askAbout: askAbout,
		askOf: askOf,
		fillAsk: fillAsk,
		settle: settle,
		watch: watch,
	};
}
