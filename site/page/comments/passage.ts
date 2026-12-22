// Finds and highlights passages

import { mentionsClaude } from "../../../shared/owner-protocol.ts";
import { occurrenceOf } from "../comments.ts";
import { el } from "../dom.ts";
import type { SavedComment, Thread } from "../types.ts";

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

type TextPiece = { node: Text; start: number };
type Formula = { node: Element; start: number; end: number };
type FieldText = {
	text: string;
	pieces: TextPiece[];
	formulas: Formula[];
};

function texOf(math: Element): string {
	const source = math.querySelector('annotation[encoding="application/x-tex"]');
	return (source ?? math).textContent ?? "";
}

// Field text, formulas as TeX
export function fieldText(field: Element): FieldText {
	const found: FieldText = { text: "", pieces: [], formulas: [] };
	function visit(parent: Node) {
		for (const node of parent.childNodes) {
			if (node instanceof Text) {
				found.pieces.push({ node: node, start: found.text.length });
				found.text += node.data;
			} else if (node instanceof Element && node.hasAttribute("data-tex")) {
				const start = found.text.length;
				found.text += node.getAttribute("data-tex");
				found.formulas.push({ node, start, end: found.text.length });
			} else if (
				node instanceof Element &&
				node.hasAttribute("data-tex-open")
			) {
				found.text += node.getAttribute("data-tex-open");
				visit(node);
				found.text += node.getAttribute("data-tex-close") ?? "";
			} else if (node instanceof Element && node.matches(".katex")) {
				const quote = node.closest(".katex-display") ? "$$" : "$";
				const start = found.text.length;
				found.text += quote + texOf(node) + quote;
				found.formulas.push({
					node: node,
					start: start,
					end: found.text.length,
				});
			} else visit(node);
		}
	}
	visit(field);
	return found;
}

function precedes(node: Node, container: Node, offset: number): boolean {
	const next = container.childNodes[offset];
	if (next)
		return Boolean(
			next.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING,
		);
	return (
		container.contains(node) ||
		!(
			container.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING
		)
	);
}

function textOffset(
	whole: FieldText,
	container: Node,
	offset: number,
	isStart: boolean,
) {
	for (const formula of whole.formulas) {
		if (formula.node.contains(container))
			return isStart ? formula.start : formula.end;
	}
	let count = 0;
	for (const piece of whole.pieces) {
		if (piece.node === container) return piece.start + offset;
		if (precedes(piece.node, container, offset))
			count = piece.start + piece.node.data.length;
	}
	for (const formula of whole.formulas) {
		if (precedes(formula.node, container, offset))
			count = Math.max(count, formula.end);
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
	const whole = fieldText(field);
	let start = textOffset(whole, range.startContainer, range.startOffset, true);
	let end = textOffset(whole, range.endContainer, range.endOffset, false);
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
	const whole = fieldText(field);
	for (const formula of whole.formulas) {
		if (formula.start >= end || formula.end <= start) continue;
		// KaTeX centres its direct child
		const shown = formula.node.closest(".katex-display") ?? formula.node;
		const mark = el("mark", { class: "comment-mark", "data-thread": threadId });
		shown.replaceWith(mark);
		mark.append(shown);
	}
	for (const piece of whole.pieces) {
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
