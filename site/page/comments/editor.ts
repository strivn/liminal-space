// The comment box

import type { CommentView } from "../comment-board.ts";
import { el } from "../dom.ts";
import { withIcon } from "../icons.ts";
import {
	acceptMention,
	mentionNodes,
	mentionSuggestion,
	suggestionChip,
} from "../mention.ts";

export type EditorNeeds = {
	touchQuery: MediaQueryList;
	phoneQuery: MediaQueryList;
	saveDraft: (view: CommentView, text: string) => void;
	closeDraft: (view: CommentView) => void;
};

export function createEditor(needs: EditorNeeds): {
	editor: (view: CommentView) => HTMLFormElement;
} {
	const touchQuery = needs.touchQuery;
	const phoneQuery = needs.phoneQuery;
	const saveDraft = needs.saveDraft;
	const closeDraft = needs.closeDraft;

	function editor(view: CommentView) {
		const draft = view.draft;
		if (draft === null) throw new Error("No comment box to draw");
		const textarea = el("textarea", { rows: "3", "aria-label": "Comment" });
		textarea.value = draft.text;
		const save = withIcon(
			el("button", { type: "submit", class: "comment-editor__save" }),
			"Save",
		);
		save.append(el("kbd", { class: "keycap" }, "↵"));
		const cancel = withIcon(
			el("button", { type: "button", class: "comment-editor__cancel" }),
			"Cancel",
		);
		// Layer shows the suggestion
		const layer = el("div", {
			class: "comment-editor__layer",
			"aria-hidden": "true",
		});
		// Chip accepts on touch screens
		const chipSlot = el("div", { class: "comment-editor__chip-slot" });
		const form = el(
			"form",
			{ class: "comment-editor" },
			el("div", { class: "comment-editor__field" }, layer, textarea),
			chipSlot,
			el(
				"div",
				{ class: "comment-editor__buttons" },
				save,
				cancel,
				el(
					"span",
					{ class: "comment-editor__hint" },
					hintKey("Shift", "⇧"),
					hintKey("Enter", "↵"),
					" new line",
				),
			),
		);
		// Colour @Claude, show suggestion
		const drawLayer = () => {
			const text = textarea.value;
			const caret = textarea.selectionStart;
			const suggestion = mentionSuggestion(text, caret);
			layer.replaceChildren();
			if (
				suggestion !== null &&
				caret === textarea.selectionEnd &&
				document.activeElement === textarea
			) {
				layer.append(
					...mentionNodes(text.slice(0, caret)),
					el("span", { class: "comment-editor__suggestion" }, suggestion),
					// Keep line wrapping equal
					...mentionNodes(text.slice(caret)),
				);
			} else {
				layer.append(...mentionNodes(text));
			}
			// Trailing newline needs a space
			if (text.endsWith("\n")) layer.append(" ");
			layer.scrollTop = textarea.scrollTop;
			// Chip survives a blur
			const chip =
				touchQuery.matches && caret === textarea.selectionEnd
					? suggestionChip(suggestion, acceptSuggestion)
					: null;
			chipSlot.replaceChildren(...(chip ? [chip] : []));
		};
		const acceptSuggestion = () => {
			textarea.focus({ preventScroll: phoneQuery.matches });
			acceptMention(textarea);
		};
		const updateSave = () => {
			save.disabled = textarea.value.trim() === "";
		};
		textarea.addEventListener("input", () => {
			draft.text = textarea.value;
			updateSave();
			drawLayer();
		});
		// Caret moves without input
		for (const name of ["keyup", "click", "focus", "blur", "scroll"])
			textarea.addEventListener(name, drawLayer);
		textarea.addEventListener("keydown", (event) => {
			// Tab or right arrow accepts
			const atEnd =
				textarea.selectionStart === textarea.value.length &&
				textarea.selectionEnd === textarea.value.length;
			const plain = !(
				event.shiftKey ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey
			);
			const suggested =
				mentionSuggestion(textarea.value, textarea.selectionStart) !== null &&
				textarea.selectionStart === textarea.selectionEnd;
			if (
				suggested &&
				plain &&
				(event.key === "Tab" || (event.key === "ArrowRight" && atEnd))
			) {
				event.preventDefault();
				acceptSuggestion();
				return;
			}
			const saves =
				event.metaKey ||
				event.ctrlKey ||
				(plain && !event.isComposing && !touchQuery.matches);
			if (event.key === "Enter" && saves) {
				event.preventDefault();
				form.requestSubmit();
			}
			// Keep the side panel open
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				closeDraft(view);
			}
		});
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			if (textarea.value.trim() === "") return;
			saveDraft(view, textarea.value);
		});
		cancel.addEventListener("click", () => closeDraft(view));
		drawLayer();
		updateSave();
		return form;
	}

	return { editor: editor };
}

function hintKey(word: string, symbol: string): HTMLElement {
	return el(
		"kbd",
		{ class: "keycap" },
		el("span", { class: "keycap__word" }, word),
		el("span", { class: "keycap__symbol", "aria-hidden": "true" }, symbol),
	);
}
