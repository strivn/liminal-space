// Mentions in comments

import { CLAUDE_MENTION } from "../../shared/owner-protocol.ts";
import { el } from "./dom.ts";
import { textNodesOutside } from "./typeset.ts";

export const MENTIONS = ["@Claude"] as const;

const WORD_AT_CARET = /(?<![^\s])@[^\s@]*$/u;

export function wordAtCaret(
	text: string,
	caret: number,
): { word: string; start: number } | null {
	const found = WORD_AT_CARET.exec(text.slice(0, caret));
	if (found === null) return null;
	return { word: found[0], start: found.index };
}

export function mentionFor(word: string): string | null {
	const typed = word.toLowerCase();
	for (const mention of MENTIONS) {
		if (mention.length > word.length && mention.toLowerCase().startsWith(typed))
			return mention;
	}
	return null;
}

export function mentionSuggestion(text: string, caret: number): string | null {
	const found = wordAtCaret(text, caret);
	if (found === null) return null;
	const mention = mentionFor(found.word);
	if (mention === null) return null;
	return mention.slice(found.word.length);
}

const CLAUDE_MENTIONS = new RegExp(CLAUDE_MENTION.source, "giu");

export function mentionNodes(text: string): (string | HTMLElement)[] {
	const nodes: (string | HTMLElement)[] = [];
	let from = 0;
	for (const found of text.matchAll(CLAUDE_MENTIONS)) {
		nodes.push(text.slice(from, found.index));
		nodes.push(el("span", { class: "claude-mention" }, found[0]));
		from = found.index + found[0].length;
	}
	nodes.push(text.slice(from));
	return nodes.filter((node) => node !== "");
}

export function acceptMention(box: HTMLTextAreaElement): void {
	const caret = box.selectionStart;
	const found = wordAtCaret(box.value, caret);
	if (found === null) return;
	const mention = mentionFor(found.word);
	if (mention === null) return;
	const completed = `${mention} `;
	box.value =
		box.value.slice(0, found.start) + completed + box.value.slice(caret);
	const at = found.start + completed.length;
	box.setSelectionRange(at, at);
	box.dispatchEvent(new Event("input"));
}

export function suggestionChip(
	suggestion: string | null,
	onAccept: () => void,
): HTMLButtonElement | null {
	if (suggestion === null) return null;
	const mention = MENTIONS.find((one) => one.endsWith(suggestion));
	const chip = el(
		"button",
		{ type: "button", class: "comment-editor__chip" },
		mention ?? suggestion,
	);
	// Keep focus on the box
	chip.addEventListener("pointerdown", (event) => event.preventDefault());
	chip.addEventListener("mousedown", (event) => event.preventDefault());
	chip.addEventListener("click", onAccept);
	return chip;
}

export function colourMentions(element: HTMLElement): void {
	for (const node of textNodesOutside(element, ".katex, a")) {
		const nodes = mentionNodes(node.data);
		if (nodes.every((part) => typeof part === "string")) continue;
		node.replaceWith(...nodes);
	}
}
