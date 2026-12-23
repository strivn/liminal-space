// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	fieldText,
	selectedPassage,
	wrapPassage,
} from "../../site/page/comments/passage.ts";
import { findPassage } from "../../site/page/comments.ts";
import { el } from "../../site/page/dom.ts";
import { renderEntry } from "../../site/page/entry.ts";
import { literalPieces, proseNodes } from "../../site/page/text.ts";
import { linkAddresses, typeset } from "../../site/page/typeset.ts";
import { loadKatex, unloadKatex } from "./page-site.ts";

const consoleCalls: unknown[][] = [];

beforeEach(() => {
	loadKatex();
	for (const level of ["error", "warn", "log", "info", "debug"] as const)
		vi.spyOn(console, level).mockImplementation((...args) => {
			consoleCalls.push(args);
		});
});

afterEach(() => {
	vi.restoreAllMocks();
	unloadKatex();
	document.body.replaceChildren();
	consoleCalls.length = 0;
});

// Math shown as ⟨its TeX⟩
function shown(element: Element): string {
	const copy = element.cloneNode(true);
	if (!(copy instanceof Element)) throw new Error("not an element");
	for (const math of copy.querySelectorAll(".katex")) {
		const source = math.querySelector(
			'annotation[encoding="application/x-tex"]',
		);
		math.replaceWith(`⟨${source?.textContent ?? "?"}⟩`);
	}
	return copy.textContent ?? "";
}

function typesetText(text: string): HTMLElement {
	const paragraph = el("p", { class: "entry__abstract" }, text);
	document.body.append(paragraph);
	typeset(paragraph);
	return paragraph;
}

function rawCommands(element: Element): string[] {
	const outsideMath = shown(element).replace(/⟨[^⟩]*⟩/g, "");
	return outsideMath.match(/\\[a-zA-Z]+|\\./g) ?? [];
}

type Case = {
	name: string;
	tex: string;
	shows: string;
	elements?: string[];
};

// Catalogue first, then extra cases
const CASES: Case[] = [
	{
		name: "emph shows emphasis",
		tex: "we \\emph{really} mean it",
		shows: "we really mean it",
		elements: ["em"],
	},
	{
		name: "underlined bold letters show both",
		tex: "C$^2$R (\\underline{\\textbf{C}}ross-sample)",
		shows: "C⟨^2⟩R (Cross-sample)",
		elements: ["u strong"],
	},
	{
		name: "\\underline shows underlined words",
		tex: "an \\underline{important} word",
		shows: "an important word",
		elements: ["u"],
	},
	{
		name: "\\textsubscript shows a subscript",
		tex: "JailMeter\\textsubscript{SLM} model",
		shows: "JailMeterSLM model",
		elements: ["sub"],
	},
	{
		name: "\\textsuperscript shows a superscript",
		tex: "the 2\\textsuperscript{nd} place",
		shows: "the 2nd place",
		elements: ["sup"],
	},
	{
		name: "\\textrm, \\textsf and \\textnormal show their words",
		tex: "\\textrm{a} \\textsf{b} \\textnormal{c}",
		shows: "a b c",
	},
	{
		name: "\\mbox and \\text show their words",
		tex: "\\mbox{word} and \\text{word}",
		shows: "word and word",
	},
	{
		name: "\\textcolor shows only its words",
		tex: "\\textcolor{red}{\\textbf{Warning: harmful content.}}",
		shows: "Warning: harmful content.",
		elements: ["strong"],
	},
	{
		name: "a \\color group shows only its words",
		tex: "{\\color{red} Warning} here",
		shows: "Warning here",
	},
	{
		name: "\\em, \\bf, \\it, \\sc and \\tt groups show their formatting",
		tex: "a {\\em bold} claim, {\\bf B}, {\\it I}, {\\sc S}, {\\tt T}",
		shows: "a bold claim, B, I, S, T",
		elements: ["em", "strong", "i", ".small-caps", "code"],
	},
	{
		name: "accents become accented letters",
		tex: 'Sch\\"olkopf, Erd\\H{o}s, G\\"{o}del, \\\'Ecole, na\\"ive, \\c{C}elik, \\v{S}ar',
		shows: "Schölkopf, Erdős, Gödel, École, naïve, Çelik, Šar",
	},
	{
		name: "accents in braces become accented letters",
		tex: "{\\\"o} {\\'e} \\~{n} \\={a} \\.{z} \\u{g} \\^{o} \\`a",
		shows: "ö é ñ ā ż ğ ô à",
	},
	{
		name: "\\ss, \\o, \\aa, \\L and \\ae become their letters",
		tex: "Stra\\ss e, \\o rsted, \\aa, \\L ukasz, \\ae",
		shows: "Straße, ørsted, å, Łukasz, æ",
	},
	{
		name: "TeX quotes become curly quotes",
		tex: "``debate'' and `single'",
		shows: "“debate” and ‘single’",
	},
	{
		name: "two hyphens become an en dash and three an em dash",
		tex: "pages 1--10 --- really",
		shows: "pages 1–10 — really",
	},
	{
		name: "a tilde between two words becomes a no-break space",
		tex: "RoboTwin~2.0 in Phase~I",
		shows: "RoboTwin\u00a02.0 in Phase\u00a0I",
	},
	{
		name: "escaped characters and braces become the characters",
		tex: "50\\% of A\\&B, \\#1, a\\_b, \\$5, set \\{0\\}",
		shows: "50% of A&B, #1, a_b, $5, set {0}",
	},
	{
		name: "spacing commands become a space or nothing",
		tex: "a\\,b a\\;b a\\:b a\\!b a\\ b \\quad c\\qquad d",
		shows: "a\u202fb a b a b ab a b c d",
	},
	{
		name: "\\xspace after a space becomes nothing",
		tex: "our \\xspace method",
		shows: "our method",
	},
	{
		name: "\\ldots and \\dots become an ellipsis",
		tex: "a, b, \\ldots, z and \\dots",
		shows: "a, b, …, z and …",
	},
	{
		name: "text symbols become their characters",
		tex: "\\LaTeX{} and \\TeX, \\S 3, \\dag, \\textendash, \\textemdash, \\textasciitilde",
		shows: "LaTeX and TeX, § 3, †, –, —, ~",
	},
	{
		name: "\\cite, \\citep and \\citet show the key in brackets",
		tex: "as shown~\\cite{a}, \\citep{b}, \\citet{c} did",
		shows: "as shown\u00a0[a], [b], [c] did",
	},
	{
		name: "\\ref and \\eqref stay as written",
		tex: "see \\ref{fig:1} and \\eqref{eq:2}",
		shows: "see \\ref{fig:1} and \\eqref{eq:2}",
	},
	{
		name: "\\footnote shows its words in brackets",
		tex: "a claim\\footnote{a note} here",
		shows: "a claim (a note) here",
	},
	{
		name: "\\label is dropped",
		tex: "text\\label{sec:x} more",
		shows: "text more",
	},
	{
		name: "\\href shows its words as a link",
		tex: "code at \\href{https://x.org/a}{our repo}",
		shows: "code at our repo",
		elements: ["a"],
	},
	{
		name: "\\url shows its address as a link",
		tex: "see \\url{https://x.org/a}",
		shows: "see https://x.org/a",
		elements: ["a"],
	},
	{
		name: "an author's own macro with braces stays as written",
		tex: "we propose \\pathmoe{}, which",
		shows: "we propose \\pathmoe{}, which",
	},
	{
		name: "an author's own macro without braces stays as written",
		tex: "\\ourapproach outperforms",
		shows: "\\ourapproach outperforms",
	},
	{
		name: "\\eg, \\ie and \\etal become their words",
		tex: "models, \\eg, GPT; \\ie, big; Smith \\etal",
		shows: "models, e.g., GPT; i.e., big; Smith et al.",
	},
	{
		name: "a line break becomes a space",
		tex: "line one\\\\ line two \\newline three",
		shows: "line one line two three",
	},
	{
		name: "a list shows a bullet for each item",
		tex: "\\begin{itemize}\\item one \\item two\\end{itemize}",
		shows: "• one • two",
	},
	{
		name: "inline math in dollars shows as math",
		tex: "where $\\alpha = 0.5$ holds",
		shows: "where ⟨\\alpha = 0.5⟩ holds",
	},
	{
		name: "display math in double dollars shows as math",
		tex: "$$\\sum_i x_i$$ done",
		shows: "⟨\\sum_i x_i⟩ done",
	},
	{
		name: "math in TeX parentheses shows as math",
		tex: "a width\\(\\times k\\) factor",
		shows: "a width⟨\\times k⟩ factor",
	},
	{
		name: "math in TeX brackets shows as math",
		tex: "\\[E=mc^2\\] done",
		shows: "⟨E=mc^2⟩ done",
	},
	{
		name: "a bare percent in math shows as a percent",
		tex: "$50%$ of runs",
		shows: "⟨50\\%⟩ of runs",
	},
	{
		name: "dollar amounts stay plain text",
		tex: "costs $5 and $10 per run",
		shows: "costs $5 and $10 per run",
	},
	{
		name: "one dollar amount stays plain text",
		tex: "costs $5 per run",
		shows: "costs $5 per run",
	},
	{
		name: "Unicode in math shows as math",
		tex: "$κ= nρ^2/d$ number",
		shows: "⟨κ= nρ^2/d⟩ number",
	},
	{
		name: "an unknown macro in math stays as written",
		tex: "$\\model$ beats it",
		shows: "$\\model$ beats it",
	},
	{
		name: "math KaTeX cannot read stays as written",
		tex: "$\\frac{1}{$ end",
		shows: "$\\frac{1}{$ end",
	},
	{
		name: "a formatting command without its closing brace stays as written",
		tex: "\\textbf{unclosed text",
		shows: "\\textbf{unclosed text",
	},
	{
		name: "a starred sectioning command keeps its words",
		tex: "\\section*{Intro} text",
		shows: "Intro text",
	},
	{
		name: "math commands outside dollars show as math",
		tex: "x \\approx y and \\times 2",
		shows: "x ⟨\\approx⟩ y and ⟨\\times⟩ 2",
	},
	{
		name: "\\mathbb outside dollars shows as math",
		tex: "over \\mathbb{R} space",
		shows: "over ⟨\\mathbb{R}⟩ space",
	},
	{
		name: "math inside emphasis shows as math",
		tex: "\\emph{the $x$ term}",
		shows: "the ⟨x⟩ term",
		elements: ["em"],
	},
	{
		name: "a percent sign in text stays as written",
		tex: "results % hidden comment",
		shows: "results % hidden comment",
	},
	{
		name: "$\\sim$ before a number stays math",
		tex: "about $\\sim$73\\% of runs",
		shows: "about ⟨\\sim⟩73% of runs",
	},
	{
		name: "$\\times$ between numbers stays math",
		tex: "at 1920$\\times$1080 px",
		shows: "at 1920⟨\\times⟩1080 px",
	},
	{
		name: "a less-than sign in dollars before a number stays math",
		tex: "only $<$3\\% fail",
		shows: "only ⟨<⟩3% fail",
	},
	{
		name: "a tilde before a number stays a tilde",
		tex: "up to ~4 AUC points",
		shows: "up to ~4 AUC points",
	},
	{
		name: "a single TeX quote around an apostrophe becomes curly quotes",
		tex: "the `don't care' value",
		shows: "the ‘don't care’ value",
	},
	{
		name: "\\xspace after a word becomes a space",
		tex: "BERT\\xspace is",
		shows: "BERT is",
	},
	{
		name: "a citation's page note is dropped",
		tex: "shown \\citep[p.~3]{lee21}",
		shows: "shown [lee21]",
	},
	{
		name: "\\etal before a period keeps one period",
		tex: "by Lee \\etal. now",
		shows: "by Lee et al. now",
	},
	{
		name: "a math command with arguments and a power shows as math",
		tex: "vectors in \\mathbb{R}^n",
		shows: "vectors in ⟨\\mathbb{R}^n⟩",
	},
	{
		name: "a Greek letter outside dollars shows as math",
		tex: "the \\alpha-helix",
		shows: "the ⟨\\alpha⟩-helix",
	},
	{
		name: "a math command in its own braces shows as math without the braces",
		tex: "the privacy parameter {\\varepsilon} that",
		shows: "the privacy parameter ⟨{\\varepsilon}⟩ that",
	},
	{
		name: "a dollar sign after a space does not close math",
		tex: "it costs $5 or $ in total",
		shows: "it costs $5 or $ in total",
	},
	{
		name: "a dollar amount right after another stays plain text",
		tex: "costs $3$4",
		shows: "costs $3$4",
	},
	{
		name: "a tilde after an opening bracket stays a tilde",
		tex: "point clouds (~100K primitives)",
		shows: "point clouds (~100K primitives)",
	},
	{
		name: "a tilde between two digits stays a tilde",
		tex: "scans drop by 1~2%",
		shows: "scans drop by 1~2%",
	},
	{
		name: "double TeX quotes closed by a straight quote become curly quotes",
		tex: "a ``Reasoning Trap\": while the MASs' design",
		shows: "a “Reasoning Trap”: while the MASs' design",
	},
	{
		name: "an opening TeX quote with no closing quote stays as written",
		tex: "a ``loose quote and the MASs' design",
		shows: "a ``loose quote and the MASs' design",
	},
	{
		name: "a price before a formula stays text and the formula shows as math",
		tex: "a $5 bill and a $10 bill, where $n=3$",
		shows: "a $5 bill and a $10 bill, where ⟨n=3⟩",
	},
	{
		name: "a price before a formula in dollars stays text",
		tex: "It costs $5 per run, and $x$ is the cost.",
		shows: "It costs $5 per run, and ⟨x⟩ is the cost.",
	},
	{
		name: "a formula with a space before its closing dollar shows as math",
		tex: "the set $S $ and $T$",
		shows: "the set ⟨S ⟩ and ⟨T⟩",
	},
	{
		name: "a power in dollars before a number stays math",
		tex: "about $10^{3}$5 runs",
		shows: "about ⟨10^{3}⟩5 runs",
	},
];

for (const tex of CASES) {
	test(tex.name, () => {
		const paragraph = typesetText(tex.tex);
		expect(shown(paragraph)).toBe(tex.shows);
		if (!tex.shows.includes("\\")) expect(rawCommands(paragraph)).toEqual([]);
		for (const element of tex.elements ?? [])
			expect(paragraph.querySelector(element), element).not.toBeNull();
		expect(consoleCalls).toEqual([]);
	});
}

test("TeX colour sets no style on the page", () => {
	const paragraph = typesetText("a \\textcolor{red}{x} {\\color{blue} y}");
	expect(paragraph.querySelector("[style]")).toBeNull();
});

test("a tilde becomes a space only between two non-space characters", () => {
	const paragraph = typesetText("a~b ~c d~ e~");
	expect(shown(paragraph)).toBe("a\u00a0b ~c d~ e~");
});

test("a web address with a tilde and two hyphens stays as written and still links", () => {
	const paragraph = typesetText("see https://x.edu/~a--b for code");
	linkAddresses(paragraph);
	expect(paragraph.textContent).toBe("see https://x.edu/~a--b for code");
	expect(paragraph.querySelector("a")?.getAttribute("href")).toBe(
		"https://x.edu/~a--b",
	);
});

test("a TeX link's words are not converted", () => {
	const paragraph = typesetText("see \\href{https://x.edu}{a--b~c}");
	expect(paragraph.querySelector("a")?.textContent).toBe("a--b~c");
});

test("a Claude reply with a tilde percentage and a dollar amount stays as written", () => {
	const reply = el(
		"p",
		{ class: "comment__text" },
		"about ~30% of runs cost $5",
	);
	typeset(reply);
	linkAddresses(reply);
	expect(shown(reply)).toBe("about ~30% of runs cost $5");
	expect(consoleCalls).toEqual([]);
});

const LARGE_TEXT_LENGTH = 100_000;
const READ_LIMIT_MS = 250;

test("security: 100 KB of unclosed groups, accents, quotes, citations or dollar amounts is read within 250 ms", () => {
	const units = [
		"{\\x ",
		"\\'{",
		"``a ",
		"`a ",
		"\\alpha{",
		"$1 ",
		"\\cite[a ",
	];
	const readers = [
		(text: string) => proseNodes(text, 0),
		(text: string) => literalPieces(text),
	];
	for (const unit of units) {
		const repeat = Math.ceil(LARGE_TEXT_LENGTH / unit.length);
		const text = `${unit.repeat(repeat)}a$5`;
		for (const reader of readers) {
			const start = performance.now();
			reader(text);
			expect(performance.now() - start, unit).toBeLessThan(READ_LIMIT_MS);
		}
	}
});

test("formatting nested deeper than 32 levels stays as written inside", () => {
	const depth = 40;
	const tex = `${"\\emph{".repeat(depth)}x${"}".repeat(depth)}`;
	const paragraph = typesetText(tex);
	expect(paragraph.querySelectorAll("em")).toHaveLength(32);
	expect(shown(paragraph)).toContain("\\emph{x}");
});

function storedAbstract(abstract: string): HTMLElement {
	const article = renderEntry(
		{ id: "arxiv:2601.00003", type: "paper", title: "A paper", abstract },
		null,
	);
	document.body.append(article);
	const field = article.querySelector<HTMLElement>(".entry__abstract");
	if (field === null) throw new Error("no abstract");
	return field;
}

test("a passage saved over TeX quotes and a dash on a stored entry still anchors", () => {
	const abstract = storedAbstract("A ``robust'' model -- fast and small.");
	const passage = "``robust'' model --";
	const start = findPassage(fieldText(abstract).text, passage, 1);
	expect(start).toBe(2);
	wrapPassage(abstract, start, start + passage.length, "t1");
	const marks = abstract.querySelectorAll('mark[data-thread="t1"]');
	expect(Array.from(marks, (mark) => mark.textContent).join("")).toBe(
		"“robust” model –",
	);
});

test("a passage saved over a converted accent, formatting and math still anchors", () => {
	const abstract = storedAbstract(
		'By G{\\"o}del, an \\underline{exact} bound \\approx 5.',
	);
	const passage = 'G{\\"o}del, an \\underline{exact} bound \\approx';
	expect(findPassage(fieldText(abstract).text, passage, 1)).toBe(3);
});

test("a selection over converted TeX gives the passage in its TeX source", () => {
	const abstract = storedAbstract("A ``robust'' model.");
	const range = document.createRange();
	range.setStart(abstract, 0);
	range.setEnd(abstract, abstract.childNodes.length);
	const selection = document.getSelection();
	if (selection === null) throw new Error("no selection");
	selection.removeAllRanges();
	selection.addRange(range);
	expect(selectedPassage(selection)?.passage).toBe("A ``robust'' model.");
});
