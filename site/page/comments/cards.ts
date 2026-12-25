// A thread's card

import type { CommentAuthor } from "../../../shared/owner-protocol.ts";
import { actionButton, iconAction } from "../buttons.ts";
import type {
	Ask,
	CommentStore,
	CommentView,
	Draft,
} from "../comment-board.ts";
import { commentTime, replyCountText, showsFolded } from "../comments.ts";
import { siteFile } from "../data.ts";
import { el, status } from "../dom.ts";
import { iconSvg } from "../icons.ts";
import { colourMentions } from "../mention.ts";
import { needsSignIn, reloadButton } from "../owner.ts";
import type { SavedComment, Thread } from "../types.ts";
import { linkAddresses, typeset } from "../typeset.ts";

const AUTHOR_NAMES: Record<CommentAuthor, string> = {
	owner: "You",
	claude: "Claude",
};

type CardsNeeds = {
	store: CommentStore;
	editor: (view: CommentView) => HTMLFormElement;
	openDraft: (view: CommentView, draft: Draft) => void;
	deleteComment: (view: CommentView, thread: Thread, index: number) => void;
	askOf: (thread: Thread) => Ask | null;
	fillAsk: (
		node: HTMLElement,
		entryId: string,
		threadId: string,
		ask: Ask,
	) => void;
	articleOf: (view: CommentView) => HTMLElement;
	drawView: (view: CommentView) => void;
	replyBox: (
		boxClass: string,
		text: string,
	) => HTMLParagraphElement | HTMLDivElement;
	retrySave: (entryId: string, threadId: string, commentId: string) => void;
};

export function foldButton(
	unfolded: Set<string>,
	text: HTMLElement,
	key: string,
): HTMLButtonElement {
	const button = actionButton("Show more", () => {
		open = !open;
		if (open) unfolded.add(key);
		else unfolded.delete(key);
		show(open);
	});
	const show = (open: boolean) => {
		text.classList.toggle("comment__text--folded", !open);
		button.textContent = open ? "Show less" : "Show more";
		button.setAttribute("aria-expanded", String(open));
	};
	let open = unfolded.has(key);
	show(open);
	button.hidden = true;
	new ResizeObserver(() => {
		if (open) {
			button.hidden = false;
			return;
		}
		button.hidden = text.scrollHeight <= text.clientHeight;
	}).observe(text);
	return button;
}

export function createCards(needs: CardsNeeds): {
	threadCard: (
		view: CommentView,
		thread: Thread,
		missing: boolean,
		inPanel: boolean,
	) => HTMLElement;
	keepOrphanedText: (view: CommentView, threads: Thread[]) => void;
} {
	const store = needs.store;
	const editor = needs.editor;
	const openDraft = needs.openDraft;
	const deleteComment = needs.deleteComment;
	const askOf = needs.askOf;
	const fillAsk = needs.fillAsk;
	const articleOf = needs.articleOf;
	const drawView = needs.drawView;
	const replyBox = needs.replyBox;
	const retrySave = needs.retrySave;

	function commentNode(
		view: CommentView,
		thread: Thread,
		comment: SavedComment,
		index: number,
	) {
		const author = AUTHOR_NAMES[comment.author || "owner"];
		let when = ` · ${commentTime(comment.created, new Date())}`;
		if (comment.edited) when += " · edited";
		// Claude's name in orange
		const byline =
			comment.author === "claude"
				? [
						el(
							"span",
							{ class: "comment__tile" },
							el("img", { src: siteFile("claude-sonnet.svg"), alt: "" }),
						),
						el("span", { class: "comment__claude" }, author),
						when,
					]
				: [author + when];
		const node = el(
			"div",
			{ class: "comment" },
			el("p", { class: "comment__meta" }, ...byline),
		);
		const draft = view.draft;
		if (
			draft &&
			draft.kind === "edit" &&
			draft.threadId === thread.id &&
			draft.commentId === comment.id
		) {
			node.append(editor(view));
			return node;
		}
		// Claude's replies use Markdown
		let text = el("p", { class: "comment__text" }, comment.text);
		if (comment.author === "claude") {
			text = replyBox("comment__text", comment.text);
			typeset(text);
		}
		linkAddresses(text);
		// Colour only the owner's mentions
		if (comment.author !== "claude") colourMentions(text);
		node.append(text);
		const warning = store.warnings.get(comment.id)?.text;
		if (warning !== undefined)
			node.append(status("warning", warning, "comment__warning"));
		const isLast = index === thread.comments.length - 1;
		// Streamed reply stays open
		if (comment.author === "claude" && isLast && store.unfolded.has(thread.id))
			store.unfolded.add(comment.id);
		const retry = () => retrySave(view.entry.id, thread.id, comment.id);
		const edit = () =>
			openDraft(view, {
				kind: "edit",
				threadId: thread.id,
				commentId: comment.id,
				text: comment.text,
			});
		node.append(
			el(
				"div",
				{ class: "comment__actions" },
				warning?.startsWith("Not saved") && actionButton("Retry", retry),
				warning !== undefined && needsSignIn(warning) && reloadButton(),
				foldButton(store.unfolded, text, comment.id),
				// Claude's replies can't be edited
				comment.author !== "claude" && iconAction("Edit", edit),
				iconAction("Delete", () => deleteComment(view, thread, index)),
			),
		);
		return node;
	}

	function threadToggle(
		view: CommentView,
		thread: Thread,
		text: string | null,
		open: boolean,
	) {
		const name = text === null ? "Fold thread" : null;
		const click = () => {
			if (open) store.openThreads.delete(thread.id);
			else store.openThreads.add(thread.id);
			drawView(view);
			document
				.querySelector<HTMLElement>(
					`.comment-thread[data-thread="${CSS.escape(thread.id)}"] .comment-thread__toggle`,
				)
				?.focus();
		};
		return el(
			"button",
			{
				type: "button",
				class: "comment-action comment-thread__toggle",
				"aria-expanded": String(open),
				"aria-label": name,
				title: name,
				click,
			},
			text ?? iconSvg("chevrons-down-up"),
		);
	}

	function setActive(view: CommentView, threadId: string, active: boolean) {
		const marks = articleOf(view).querySelectorAll(
			`mark.comment-mark[data-thread="${CSS.escape(threadId)}"]`,
		);
		for (const mark of marks)
			mark.classList.toggle("comment-mark--active", active);
	}

	function threadCard(
		view: CommentView,
		thread: Thread,
		missing: boolean,
		inPanel: boolean,
	) {
		const mark = () => setActive(view, thread.id, true);
		const unmark = () => setActive(view, thread.id, false);
		const card = el("section", {
			class: "comment-thread",
			"data-thread": thread.id,
			tabindex: "-1",
			mouseenter: mark,
			mouseleave: unmark,
			focusin: mark,
			focusout: unmark,
		});
		if (missing)
			card.append(
				el("p", { class: "comment-thread__missing" }, "Passage not found"),
			);
		if (thread.passage && (missing || inPanel)) {
			const quote = el(
				"blockquote",
				{ class: "comment-thread__quote" },
				String(thread.passage),
			);
			typeset(quote);
			card.append(quote);
		}
		// Long threads fold the middle
		const folded = showsFolded(thread, store.openThreads);
		const last = thread.comments.length - 1;
		if (!folded && thread.comments.length >= 4)
			card.append(threadToggle(view, thread, null, true));
		thread.comments.forEach((comment, index) => {
			if (folded && index === 1) {
				const count = replyCountText(last - 1);
				card.append(threadToggle(view, thread, count, false));
			}
			if (folded && index > 0 && index < last) return;
			card.append(commentNode(view, thread, comment, index));
		});
		// Claude's answer note
		const ask = askOf(thread);
		if (ask !== null) {
			const note = el("div", {
				class: "comment-ask",
				"data-thread": thread.id,
			});
			fillAsk(note, view.entry.id, thread.id, ask);
			card.append(note);
		}
		const draft = view.draft;
		// Reply row comes last
		if (draft && draft.kind === "reply" && draft.threadId === thread.id)
			card.append(editor(view));
		else
			card.append(
				el(
					"div",
					{ class: "comment__actions comment-thread__reply" },
					iconAction("Reply", () =>
						openDraft(view, { kind: "reply", threadId: thread.id, text: "" }),
					),
				),
			);
		return card;
	}

	function keepOrphanedText(view: CommentView, threads: Thread[]) {
		const draft = view.draft;
		if (!draft || draft.kind === "new") return;
		let found = false;
		for (const thread of threads) {
			if (thread.id !== draft.threadId) continue;
			if (draft.kind === "reply") found = true;
			for (const comment of thread.comments) {
				// Only edits carry an id
				if (draft.kind === "edit" && comment.id === draft.commentId)
					found = true;
			}
		}
		if (found) return;
		view.draft = null;
		if (draft.text.trim() === "") return;
		view.draft = {
			kind: "new",
			field: null,
			passage: null,
			occurrence: null,
			text: draft.text,
			focus: false,
		};
	}

	return { threadCard: threadCard, keepOrphanedText: keepOrphanedText };
}
