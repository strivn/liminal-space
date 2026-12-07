// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import {
	fieldText,
	selectedPassage,
	unwrapPassages,
	wrapPassage,
} from "../../site/page/comments/passage.ts";
import { findPassage } from "../../site/page/comments.ts";

function title(html: string): HTMLElement {
	const field = document.createElement("h3");
	field.className = "entry__title";
	field.innerHTML = html;
	document.body.append(field);
	return field;
}

function select(
	startNode: Node,
	startOffset: number,
	endNode: Node,
	endOffset: number,
): Selection {
	const range = document.createRange();
	range.setStart(startNode, startOffset);
	range.setEnd(endNode, endOffset);
	const selection = document.getSelection();
	if (selection === null) throw new Error("the page has no selection");
	selection.removeAllRanges();
	selection.addRange(range);
	return selection;
}

function textNode(element: Element, n: number): Text {
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	let node = walker.nextNode();
	for (let i = 0; i < n; i += 1) node = walker.nextNode();
	if (!(node instanceof Text)) throw new Error(`no text node ${n}`);
	return node;
}

function formula(tex: string, display = false): string {
	const math = `<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>${tex}</mi></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="mord">${tex}</span></span></span>`;
	return display ? `<span class="katex-display">${math}</span>` : math;
}

afterEach(() => {
	document.body.replaceChildren();
});

test("a selection in a title gives its words without the outer spaces, where they start, and which occurrence they are", () => {
	const field = title(
		"Learning to learn by <em>gradient</em> descent by gradient descent",
	);
	const last = textNode(field, 2);
	const found = selectedPassage(select(last, 11, last, 20));
	if (found === null) throw new Error("the selection offers nothing");
	expect(found.field).toBe(field);
	expect(found.passage).toBe("gradient");
	expect(found.start).toBe(41);
	expect(found.occurrence).toBe(2);
});

test("a selection that runs out of the title offers nothing", () => {
	const field = title(`Energy ${formula("E=mc^2")} and mass`);
	const outside = document.createElement("p");
	outside.textContent = "Below the title";
	document.body.append(outside);
	const last = textNode(field, 2);
	expect(selectedPassage(select(last, 1, textNode(outside, 0), 5))).toBeNull();
});

test("a highlight across italic and plain text marks the whole passage, and removing it leaves the title as it was", () => {
	const html = "Learning to <em>learn</em> fast";
	const field = title(html);
	wrapPassage(field, 9, 17, "t1");
	const marks = field.querySelectorAll('mark.comment-mark[data-thread="t1"]');
	expect(Array.from(marks, (mark) => mark.textContent).join("")).toBe(
		"to learn",
	);
	unwrapPassages(field);
	expect(field.innerHTML).toBe(html);
});

test("A selection across a formula gives a passage with the formula's TeX between its dollar signs", () => {
	const field = title(`FLOPs per token (${formula("M")}) at scale`);
	const first = textNode(field, 0);
	const last = field.lastChild;
	if (!(last instanceof Text)) throw new Error("no closing text");
	const found = selectedPassage(select(first, 6, last, 4));
	if (found === null) throw new Error("the selection offers nothing");
	expect(found.passage).toBe("per token ($M$) at");
	expect(found.start).toBe(6);
	expect(found.occurrence).toBe(1);
	const display = title(`Energy ${formula("E=mc^2", true)} and mass`);
	const text = fieldText(display).text;
	expect(text).toBe("Energy $$E=mc^2$$ and mass");
});

test("A selection that starts or ends inside a formula takes in the whole formula", () => {
	const field = title(`Cost ${formula("N")} per ${formula("M")} tokens`);
	const [one, two] = Array.from(field.querySelectorAll(".katex"));
	const inside = one?.querySelector(".mord")?.firstChild;
	const after = two?.querySelector(".mord")?.firstChild;
	if (!inside || !after) throw new Error("no formula text");
	const found = selectedPassage(select(inside, 0, after, 1));
	if (found === null) throw new Error("the selection offers nothing");
	expect(found.passage).toBe("$N$ per $M$");
});

test("A saved passage with a formula is found again after a reload and wraps the rendered formula", () => {
	const html = `Cost ${formula("N")} per token`;
	const field = title(html);
	const text = fieldText(field).text;
	const start = findPassage(text, "Cost $N$", 1);
	expect(start).toBe(0);
	wrapPassage(field, start, start + "Cost $N$".length, "t1");
	const marks = field.querySelectorAll('mark.comment-mark[data-thread="t1"]');
	expect(marks.length).toBe(2);
	expect(marks[1]?.querySelector(".katex")).not.toBeNull();
	expect(fieldText(field).text).toBe(text);
	unwrapPassages(field);
	expect(field.innerHTML).toBe(html);

	const shown = `Cost ${formula("N", true)} per token`;
	const display = title(shown);
	wrapPassage(display, 0, "Cost $$N$$".length, "t3");
	expect(
		display.querySelector("mark > .katex-display > .katex"),
	).not.toBeNull();
	unwrapPassages(display);
	expect(display.innerHTML).toBe(shown);
});

test("A passage saved before formulas could be selected is still found in a field with formulas", () => {
	const field = title(`Energy ${formula("E")} and mass ${formula("m")} grows`);
	const text = fieldText(field).text;
	const start = findPassage(text, "and mass", 1);
	expect(start).toBeGreaterThan(-1);
	wrapPassage(field, start, start + "and mass".length, "t2");
	const marked = Array.from(
		field.querySelectorAll("mark.comment-mark"),
		(mark) => mark.textContent,
	).join("");
	expect(marked).toBe("and mass");
});
