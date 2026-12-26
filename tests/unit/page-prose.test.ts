// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { FIELD_CAPS } from "../../shared/entry-checks.ts";
import {
	selectedPassage,
	unwrapPassages,
	wrapPassage,
} from "../../site/page/comments/passage.ts";
import { renderEntry } from "../../site/page/entry.ts";
import { literalPieces, proseNodes } from "../../site/page/tex-prose.ts";
import { loadKatex, unloadKatex } from "../support/page-site.ts";

afterEach(() => {
	unloadKatex();
	document.body.replaceChildren();
});

function formattedAbstract() {
	loadKatex();
	const article = renderEntry(
		{
			id: "arxiv:2601.00001",
			type: "paper",
			title: "A paper",
			abstract: "A \\emph{useful \\textbf{result}}.",
		},
		null,
	);
	document.body.append(article);
	const abstract = article.querySelector<HTMLElement>(".entry__abstract");
	if (abstract === null) throw new Error("no abstract");
	return abstract;
}

test("nested TeX formatting becomes nested elements, and the abstract reads as plain text without the commands", () => {
	const abstract = formattedAbstract();
	expect(abstract.textContent).toBe("A useful result.");
	expect(abstract.querySelector("i strong, em strong, i b")).not.toBeNull();
});

test("a highlight across formatted words marks the whole passage, and removing it leaves the abstract as it was", () => {
	const abstract = formattedAbstract();
	const before = abstract.innerHTML;
	wrapPassage(abstract, 2, 15, "t1");
	const marks = abstract.querySelectorAll(
		'mark.comment-mark[data-thread="t1"]',
	);
	expect(Array.from(marks, (mark) => mark.textContent).join("")).toBe(
		"useful result",
	);
	unwrapPassages(abstract);
	expect(abstract.innerHTML).toBe(before);
});

test("a selection across formatted words gives the passage as plain text, where it starts, and which occurrence it is", () => {
	const abstract = formattedAbstract();
	const walker = document.createTreeWalker(abstract, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode())
		if (node instanceof Text) nodes.push(node);
	const first = nodes.find((node) => node.data.includes("useful"));
	const last = nodes.find((node) => node.data.includes("result"));
	if (first === undefined || last === undefined) throw new Error("no text");
	const range = document.createRange();
	range.setStart(first, first.data.indexOf("useful"));
	range.setEnd(last, last.data.indexOf("result") + "result".length);
	const selection = document.getSelection();
	if (selection === null) throw new Error("no selection");
	selection.removeAllRanges();
	selection.addRange(range);
	const found = selectedPassage(selection);
	expect(found?.passage).toBe("useful result");
	expect(found?.start).toBe(2);
	expect(found?.occurrence).toBe(1);
});

function charactersSearched(text: string, read: (text: string) => void) {
	const indexOf = String.prototype.indexOf;
	let searched = 0;
	const spy = vi
		.spyOn(String.prototype, "indexOf")
		.mockImplementation(function (this: string, search: string, from = 0) {
			const found = indexOf.call(this, search, from);
			if (this === text)
				searched += (found === -1 ? this.length : found) - from;
			return found;
		});
	try {
		read(text);
	} finally {
		spy.mockRestore();
	}
	return searched;
}

test("security: an abstract full of math openers that never close is read with work that grows in step with its length", () => {
	const reads = [
		{ ending: "\\$", read: (text: string) => literalPieces(text) },
		{ ending: "\\textit{x}", read: (text: string) => proseNodes(text, 0) },
	];
	const count = FIELD_CAPS.abstract / 2 - 12;
	for (const opener of ["\\(", "\\["]) {
		for (const { ending, read } of reads) {
			const small = charactersSearched(
				`${opener.repeat(count / 4)}${ending}`,
				read,
			);
			const large = charactersSearched(
				`${opener.repeat(count)}${ending}`,
				read,
			);
			expect(small, `${opener}: searched nothing`).toBeGreaterThan(0);
			expect(large / small, `${opener}: ${small} then ${large}`).toBeLessThan(
				8,
			);
		}
	}
});

function abstractOf(abstract: string) {
	const article = renderEntry(
		{ id: "arxiv:2601.00002", type: "paper", title: "A paper", abstract },
		null,
	);
	document.body.append(article);
	return article.querySelector<HTMLElement>(".entry__abstract");
}

test("a macro one entry defines does not change another entry's formula", () => {
	loadKatex();
	abstractOf("$\\gdef\\alpha{\\text{REDEFINED}}\\alpha$");
	const later = abstractOf("$\\alpha$");
	expect(later?.querySelector(".katex-error")).toBeNull();
	expect(later?.querySelector(".katex-mathml")?.textContent).not.toContain(
		"REDEFINED",
	);
	expect(later?.querySelector(".katex-mathml")?.textContent).toContain("α");
});

test("a TeX command named like a built-in property is left as text", () => {
	for (const command of ["constructor", "toString", "valueOf"]) {
		const text = `before \\${command}{b} after`;
		expect(proseNodes(text, 0)).toEqual([text]);
	}
});
