import { isJsonObject } from "../../shared/narrow.ts";
import {
	type Study,
	type StudyPiece,
	type StudyWord,
	studyProblems,
} from "../../shared/study-protocol.ts";

export type Field = "title" | "description";

export const FIELD_CLASS: Record<Field, string> = {
	title: "entry__title",
	description: "entry__description",
};

export function isWord(piece: StudyPiece): piece is StudyWord {
	return "syllables" in piece;
}

export function fieldText(article: Element, field: Field): string {
	return article.querySelector(`.${FIELD_CLASS[field]}`)?.textContent ?? "";
}

export function readStudy(json: unknown, article: Element): Study | null {
	const entry = {
		id: article.id,
		title: fieldText(article, "title"),
		description: fieldText(article, "description"),
	};
	if (!isJsonObject(json) || studyProblems(json, entry).length > 0) return null;
	return json as Study;
}

export function wordAt(
	pieces: StudyPiece[],
	offset: number,
): { word: StudyWord; start: number } | null {
	let start = 0;
	for (const piece of pieces) {
		const end = start + piece.text.length;
		if (offset >= start && offset < end) {
			if (isWord(piece)) return { word: piece, start: start };
			return null;
		}
		start = end;
	}
	return null;
}

export function rangeOf(
	field: Element,
	start: number,
	end: number,
): Range | null {
	const range = document.createRange();
	const nodes = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
	let position = 0;
	let started = false;
	for (let node = nodes.nextNode(); node !== null; node = nodes.nextNode()) {
		const length = node.nodeValue?.length ?? 0;
		if (!started && start < position + length) {
			range.setStart(node, start - position);
			started = true;
		}
		if (started && end <= position + length) {
			range.setEnd(node, end - position);
			return range;
		}
		position += length;
	}
	return null;
}

export function offsetIn(
	field: Element,
	node: Node,
	offset: number,
): number | null {
	if (!field.contains(node) || node.nodeType !== Node.TEXT_NODE) return null;
	const nodes = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
	let position = 0;
	for (let at = nodes.nextNode(); at !== null; at = nodes.nextNode()) {
		if (at === node) return position + offset;
		position += at.nodeValue?.length ?? 0;
	}
	return null;
}

export function boxAt(range: Range, x: number, y: number): DOMRect | null {
	for (const box of range.getClientRects()) {
		if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
			return box;
	}
	return null;
}
