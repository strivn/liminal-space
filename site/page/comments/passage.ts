// Finds and highlights passages

import { mentionsClaude } from "../../../shared/owner-protocol.ts";
import { occurrenceOf } from "../comments.ts";
import { el } from "../dom.ts";
import type { SavedComment, Thread } from "../types.ts";
import { textNodesOutside } from "../typeset.ts";

export type SelectedPassage = {
	field: Element;
	start: number;
	passage: string;
	occurrence: number;
	range: Range;
};

export function newId(): string {
	return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export function questionOf(thread: Thread): SavedComment | null {
	const last = thread.comments.at(-1);
	if (last === undefined) return null;
	if ((last.author || "owner") !== "owner") return null;
	if (!mentionsClaude(last.text)) return null;
	return last;
}

// Field text without typeset math
export function fieldText(field: Element): {
	text: string;
	pieces: { node: Text; start: number }[];
} {
	const pieces: { node: Text; start: number }[] = [];
	let text = "";
	for (const node of textNodesOutside(field, ".katex")) {
		pieces.push({ node: node, start: text.length });
		text += node.data;
	}
	return { text: text, pieces: pieces };
}

function textOffset(
	field: Element,
	pieces: { node: Text; start: number }[],
	container: Node,
	offset: number,
) {
	const before = document.createRange();
	before.setStart(field, 0);
	before.setEnd(container, offset);
	let count = 0;
	for (const piece of pieces) {
		if (piece.node === container) return piece.start + offset;
		// Other nodes lie before
		if (before.intersectsNode(piece.node))
			count = piece.start + piece.node.data.length;
	}
	return count;
}

function elementOf(node: Node) {
	if (node instanceof Element) return node;
	const parent = node.parentElement;
	if (parent === null) throw new Error("A selection point has no element");
	return parent;
}

export function selectedPassage(
	selection: Selection | null,
): SelectedPassage | null {
	if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
		return null;
	const range = selection.getRangeAt(0);
	const field = elementOf(range.startContainer).closest(
		".entry__title, .entry__abstract",
	);
	if (
		!field ||
		elementOf(range.endContainer).closest(".entry__title, .entry__abstract") !==
			field
	)
		return null;
	for (const math of field.querySelectorAll(".katex")) {
		if (range.intersectsNode(math)) return null;
	}
	const whole = fieldText(field);
	let start = textOffset(
		field,
		whole.pieces,
		range.startContainer,
		range.startOffset,
	);
	let end = textOffset(
		field,
		whole.pieces,
		range.endContainer,
		range.endOffset,
	);
	// charAt returns a string
	while (start < end && /\s/.test(whole.text.charAt(start))) start += 1;
	while (end > start && /\s/.test(whole.text.charAt(end - 1))) end -= 1;
	if (start === end) return null;
	const passage = whole.text.slice(start, end);
	return {
		field: field,
		start: start,
		passage: passage,
		occurrence: occurrenceOf(whole.text, passage, start),
		range: range,
	};
}

export function wrapPassage(
	field: Element,
	start: number,
	end: number,
	threadId: string,
): void {
	for (const piece of fieldText(field).pieces) {
		const length = piece.node.data.length;
		if (piece.start >= end || piece.start + length <= start) continue;
		const from = Math.max(start - piece.start, 0);
		const to = Math.min(end - piece.start, length);
		// splitText returns the second half
		let target = piece.node;
		if (to < length) target.splitText(to);
		if (from > 0) target = target.splitText(from);
		const mark = el("mark", { class: "comment-mark", "data-thread": threadId });
		target.replaceWith(mark);
		mark.append(target);
	}
}

export function unwrapPassages(field: Element): void {
	const marks = field.querySelectorAll("mark.comment-mark");
	if (marks.length === 0) return;
	for (const mark of marks) mark.replaceWith(...mark.childNodes);
	field.normalize();
}

export function fieldName(field: Element): "title" | "abstract" {
	if (field.classList.contains("entry__title")) return "title";
	return "abstract";
}
