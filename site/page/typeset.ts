import { el } from "./dom.ts";
import {
	escapePercent,
	linkPieces,
	literalPieces,
	MATH_DELIMITERS,
	type MathDelimiter,
	type ProseNode,
	proseNodes,
	safeUrl,
	texLinkPieces,
} from "./text.ts";

type MathOptions = {
	delimiters: MathDelimiter[];
	ignoredClasses: string[];
	preProcess: (math: string) => string;
	macros: Record<string, string>;
	maxSize: number;
	maxExpand: number;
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
	for (const text of textNodesOutside(node, ".katex, code")) {
		if (/\\(?:textit|emph|textbf|texttt|textsc)\s*\{/.test(text.data))
			text.replaceWith(proseFragment(text.data));
	}
	for (const text of textNodesOutside(node, ".katex, code")) {
		if (!/\\[$%&#_]/.test(text.data)) continue;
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
		});
}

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

function proseFragment(text: string): DocumentFragment {
	const fragment = document.createDocumentFragment();
	fragment.append(...proseNodes(text, 0).map(proseDom));
	return fragment;
}

function proseDom(node: ProseNode): Node | string {
	if (typeof node === "string") return node;
	const attrs = node.class === undefined ? null : { class: node.class };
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
