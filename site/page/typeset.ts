import { el } from "./dom.ts";
import { linkPieces, safeUrl, texLinkPieces } from "./links.ts";
import {
	escapePercent,
	isTexPiece,
	literalPieces,
	MATH_DELIMITERS,
	type MathDelimiter,
	type ProseNode,
	proseNodes,
} from "./tex-prose.ts";

type MathOptions = {
	delimiters: MathDelimiter[];
	ignoredClasses: string[];
	preProcess: (math: string) => string;
	macros: Record<string, string>;
	maxSize: number;
	maxExpand: number;
	errorCallback: (message: string, error: Error) => void;
};
declare const renderMathInElement:
	| ((element: HTMLElement, options: MathOptions) => void)
	| undefined;

const AUTHOR_MACROS: Record<string, string> = { "\\eps": "\\varepsilon" };

const TEX_LITERAL = "tex-literal";
const MAX_SIZE_EM = 5;
const MAX_EXPAND = 1000;

export function typeset(node: HTMLElement): void {
	texLinks(node);
	for (const text of textNodesOutside(node, ".katex, code, .text-link")) {
		if (!/[\\{~`]|--/.test(text.data)) continue;
		const nodes = proseNodes(text.data, 0);
		if (nodes.length === 1 && nodes[0] === text.data) continue;
		text.replaceWith(...nodes.map(proseDom));
	}
	for (const text of textNodesOutside(node, ".katex, code")) {
		if (!/\\[$%&#_]|\$/.test(text.data)) continue;
		text.replaceWith(
			...literalPieces(text.data).map((piece) =>
				typeof piece === "string"
					? piece
					: el("span", { class: TEX_LITERAL }, piece.literal),
			),
		);
	}
	if (typeof renderMathInElement === "function")
		renderMathInElement(node, {
			delimiters: MATH_DELIMITERS,
			ignoredClasses: [TEX_LITERAL],
			preProcess: escapePercent,
			macros: { ...AUTHOR_MACROS },
			maxSize: MAX_SIZE_EM,
			maxExpand: MAX_EXPAND,
			errorCallback: leaveAsWritten,
		});
}

// Unparsed math stays as source
function leaveAsWritten(): void {}

function texLinks(element: HTMLElement) {
	for (const node of textNodesOutside(element, ".katex, code")) {
		if (!/\\(?:href|url)\{/.test(node.data)) continue;
		const insideLink = node.parentElement?.closest("a") != null;
		node.replaceWith(
			...texLinkPieces(node.data).map((piece) => {
				if (piece.href === undefined || insideLink) return piece.text;
				return textLink(piece.text, piece.href);
			}),
		);
	}
}

function proseDom(node: ProseNode): Node | string {
	if (typeof node === "string") return node;
	if (isTexPiece(node)) return el("span", { "data-tex": node.tex }, node.shown);
	const attrs: Record<string, string> = {};
	if (node.class !== undefined) attrs.class = node.class;
	if (node.tex !== undefined) {
		attrs["data-tex-open"] = node.tex.open;
		attrs["data-tex-close"] = node.tex.close;
	}
	return el(node.tag, attrs, ...node.children.map(proseDom));
}

// Collect first; replacing breaks walking
export function textNodesOutside(element: Element, skip: string): Text[] {
	const nodes: Text[] = [];
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!(node instanceof Text)) continue;
		const parent = node.parentElement;
		if (parent && parent.closest(skip)) continue;
		nodes.push(node);
	}
	return nodes;
}

export function linkAddresses(element: HTMLElement) {
	for (const node of textNodesOutside(element, ".katex, a")) {
		const pieces = linkPieces(node.data);
		if (!pieces.some((piece) => piece.href !== undefined)) continue;
		const replacements = pieces.map((piece) => {
			const href = safeUrl(piece.href);
			if (href === null) return piece.text;
			return textLink(piece.text, href);
		});
		node.replaceWith(...replacements);
	}
}

function textLink(words: string, href: string) {
	return el("a", { class: "text-link", href: href, draggable: "false" }, words);
}
