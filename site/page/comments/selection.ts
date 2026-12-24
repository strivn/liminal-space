// Selection buttons and highlight menu

import type { CommentStore, CommentView, Draft } from "../comment-board.ts";
import { findThread } from "../comments.ts";
import { el, pageSelection, targetElement } from "../dom.ts";
import { iconSvg } from "../icons.ts";
import type { PassageAnchor } from "../types.ts";
import { fieldName, type SelectedPassage, selectedPassage } from "./passage.ts";

type SelectionNeeds = {
	store: CommentStore;
	touchQuery: MediaQueryList;
	viewOf: (node: Element) => CommentView | undefined;
	addHighlight: (view: CommentView, anchor: PassageAnchor) => void;
	removeHighlight: (view: CommentView, threadId: string) => void;
	openDraft: (view: CommentView, draft: Draft) => void;
	showThread: (view: CommentView, threadId: string) => void;
};

export function createSelection(needs: SelectionNeeds): {
	buttons: HTMLElement;
	menu: HTMLElement;
	listen: () => void;
	highlightSelection: () => boolean;
	commentOnSelection: () => boolean;
} {
	const store = needs.store;
	const touchQuery = needs.touchQuery;
	const viewOf = needs.viewOf;
	const addHighlight = needs.addHighlight;
	const removeHighlight = needs.removeHighlight;
	const openDraft = needs.openDraft;
	const showThread = needs.showThread;

	const highlightButton = el(
		"button",
		{ type: "button", class: "highlight-float" },
		"Highlight",
	);
	const floatButton = el(
		"button",
		{ type: "button", class: "comment-float" },
		"Comment",
	);
	// Icons before the words
	highlightButton.prepend(iconSvg("highlighter"));
	floatButton.prepend(iconSvg("comment"));
	highlightButton.dataset.key = "H";
	floatButton.dataset.key = "C";
	const selectionButtons = el(
		"div",
		{ class: "selection-float", hidden: "" },
		highlightButton,
		floatButton,
	);
	let offered: SelectedPassage | null = null;
	// Finger press keeps the passage
	let pressed: SelectedPassage | null = null;
	// Keep selection on press
	selectionButtons.addEventListener("mousedown", (event) =>
		event.preventDefault(),
	);
	selectionButtons.addEventListener("pointerdown", (event) => {
		if (event.pointerType === "mouse") return;
		event.preventDefault();
		pressed = offered;
	});
	selectionButtons.addEventListener("pointercancel", () => {
		pressed = null;
	});
	function takeOffered() {
		const found = offered || pressed;
		pressed = null;
		if (!found) return null;
		const view = viewOf(found.field);
		pageSelection().removeAllRanges();
		selectionButtons.hidden = true;
		if (view === undefined) throw new Error("No comments view for this entry");
		const anchor: PassageAnchor = {
			field: fieldName(found.field),
			passage: found.passage,
			occurrence: found.occurrence,
		};
		return { view: view, anchor: anchor };
	}
	function highlightSelection(): boolean {
		const taken = takeOffered();
		if (!taken) return false;
		addHighlight(taken.view, taken.anchor);
		return true;
	}
	function commentOnSelection(): boolean {
		const taken = takeOffered();
		if (!taken) return false;
		openDraft(taken.view, {
			kind: "new",
			field: taken.anchor.field,
			passage: taken.anchor.passage,
			occurrence: taken.anchor.occurrence,
			text: "",
		});
		return true;
	}
	highlightButton.addEventListener("click", highlightSelection);
	floatButton.addEventListener("click", commentOnSelection);

	// Plain buttons, not ARIA menu
	const menuComment = el("button", { type: "button" }, "Comment");
	const menuRemove = el("button", { type: "button" }, "Remove highlight");
	const highlightMenu = el(
		"div",
		{ class: "highlight-menu", hidden: "" },
		menuComment,
		menuRemove,
	);
	let menuFor: { view: CommentView; threadId: string } | null = null;
	let menuMark: HTMLElement | null = null;
	menuComment.addEventListener("click", () => {
		const target = menuFor;
		closeMenu();
		if (target === null) return;
		openDraft(target.view, {
			kind: "reply",
			threadId: target.threadId,
			text: "",
		});
	});
	menuRemove.addEventListener("click", () => {
		const target = menuFor;
		closeMenu();
		if (target === null) return;
		removeHighlight(target.view, target.threadId);
		// The highlight and menu are gone
		target.view.article
			?.querySelector<HTMLElement>(".entry__title a")
			?.focus({ preventScroll: true });
	});

	function openMenu(view: CommentView, threadId: string, mark: HTMLElement) {
		menuFor = { view: view, threadId: threadId };
		menuMark = mark;
		highlightMenu.hidden = false;
		const lines = mark.getClientRects();
		const last = lines[lines.length - 1];
		if (last === undefined) throw new Error("The highlight has no box");
		const room =
			document.documentElement.clientWidth - highlightMenu.offsetWidth - 16;
		highlightMenu.style.top = `${last.bottom + window.scrollY + 4}px`;
		highlightMenu.style.left = `${Math.max(Math.min(last.left, room), 16) + window.scrollX}px`;
		menuComment.focus();
	}

	function closeMenu() {
		menuFor = null;
		menuMark = null;
		highlightMenu.hidden = true;
	}

	function listen() {
		document.addEventListener("selectionchange", () => {
			const found = selectedPassage(document.getSelection());
			if (!found || viewOf(found.field) === undefined) {
				offered = null;
				if (pressed !== null) return;
				selectionButtons.hidden = true;
				return;
			}
			offered = found;
			closeMenu();
			selectionButtons.hidden = false;
			const asBar = touchQuery.matches;
			selectionButtons.classList.toggle("selection-float--bar", asBar);
			if (asBar) {
				selectionButtons.style.removeProperty("top");
				selectionButtons.style.removeProperty("left");
				return;
			}
			const rects = found.range.getClientRects();
			const end = rects[rects.length - 1];
			if (end === undefined) throw new Error("The selection has no box");
			const room =
				document.documentElement.clientWidth -
				selectionButtons.offsetWidth -
				16;
			selectionButtons.style.top = `${end.bottom + window.scrollY + 4}px`;
			selectionButtons.style.left = `${Math.max(Math.min(end.right, room), 16) + window.scrollX}px`;
		});

		// Highlight click replaces link
		document.addEventListener("click", (event) => {
			const target = targetElement(event);
			// Click elsewhere closes the menu
			if (!highlightMenu.contains(target)) closeMenu();
			// Selecting drag is no click
			if (
				target.closest(".entry__title a, a.text-link") &&
				!pageSelection().isCollapsed
			) {
				event.preventDefault();
				return;
			}
			const mark = target.closest("mark.comment-mark");
			if (!(mark instanceof HTMLElement)) return;
			if (!pageSelection().isCollapsed) return;
			const view = viewOf(mark);
			if (!view) return;
			event.preventDefault();
			// Missing data-thread becomes undefined
			const threadId = String(mark.dataset.thread);
			const draft = view.draft;
			const thread = findThread(store.memory, view.entry.id, threadId);
			if (threadId === "new") {
				// Drawn only while box open
				if (draft === null) throw new Error("No comment box to open");
				openDraft(view, draft);
			}
			// Reopen the reply box
			else if (draft && draft.kind === "reply" && draft.threadId === threadId)
				openDraft(view, draft);
			else if (thread !== null && thread.comments.length === 0)
				openMenu(view, threadId, mark);
			else showThread(view, threadId);
		});

		// Keys act as a click
		document.addEventListener("keydown", (event) => {
			if (event.key !== "Enter" && event.key !== " ") return;
			const mark = targetElement(event);
			if (!(mark instanceof HTMLElement)) return;
			if (!mark.matches("mark.comment-mark")) return;
			event.preventDefault();
			mark.click();
		});

		// Escape refocuses the highlight
		highlightMenu.addEventListener("keydown", (event) => {
			if (event.key !== "Escape") return;
			const held = menuFor;
			const mark = menuMark;
			closeMenu();
			if (held === null || mark === null) return;
			mark
				.closest("article")
				?.querySelector<HTMLElement>(
					`mark.comment-mark[data-thread="${CSS.escape(held.threadId)}"]`,
				)
				?.focus();
		});
	}

	return {
		buttons: selectionButtons,
		menu: highlightMenu,
		listen: listen,
		highlightSelection: highlightSelection,
		commentOnSelection: commentOnSelection,
	};
}
