import { ADDED_TYPES } from "../../shared/entry-checks.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import type { Entry } from "./types.ts";

export { contentsGroups, entryGroup } from "../../shared/entry-groups.ts";

export function shownId(id: string): string {
	if (!id.startsWith("url:") || !URL.canParse(id.slice(4))) return id;
	return new URL(id.slice(4)).hostname.replace(/^www\./, "");
}

export function metaLine(entry: Entry): string {
	const parts = [entry.type, entry.source];
	if (ADDED_TYPES.includes(entry.type)) {
		const host = linkHost(entry);
		if (host !== String(entry.source ?? "").toLowerCase()) {
			parts.push(host);
		}
	} else {
		parts.push(shownId(entry.id));
	}
	return parts.filter(Boolean).join(" · ");
}

function linkHost(entry: Entry): string {
	if (typeof entry.url === "string" && URL.canParse(entry.url)) {
		return new URL(entry.url).hostname.replace(/^www\./, "");
	}
	return shownId(entry.id);
}

function oneLine(text: string): string {
	return text.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

export function referenceText(entry: Entry): string {
	return `${oneLine(entry.title)}; ID/DOI: ${entry.id}; URL: ${entry.url}`;
}

export function safeUrl(url: unknown): string | null {
	const text = String(url || "");
	if (/^https?:\/\//i.test(text)) return text;
	return null;
}

export type TextPiece = { text: string; href?: string };

// Web addresses and DOIs
const LINK_PATTERN = /(https?:\/\/\S+)|\b(doi: *)(10\.\d{4,9}\/\S+)/gi;
const TRAILING_PUNCTUATION = ".,;:!?\"'";

function countOf(text: string, character: string) {
	return text.split(character).length - 1;
}

function trimAddress(found: string): string {
	let text = found;
	while (text.length > 0) {
		const last = text.charAt(text.length - 1);
		const sentenceEnd = TRAILING_PUNCTUATION.includes(last);
		const unmatchedParen =
			last === ")" && countOf(text, "(") < countOf(text, ")");
		const unmatchedBracket =
			last === "]" && countOf(text, "[") < countOf(text, "]");
		const unmatchedAngle =
			last === ">" && countOf(text, "<") < countOf(text, ">");
		if (!sentenceEnd && !unmatchedParen && !unmatchedBracket && !unmatchedAngle)
			break;
		text = text.slice(0, -1);
	}
	return text;
}

// Longer delimiters first
export type MathDelimiter = { left: string; right: string; display: boolean };
export const MATH_DELIMITERS: MathDelimiter[] = [
	{ left: "$$", right: "$$", display: true },
	{ left: "$", right: "$", display: false },
	{ left: "\\(", right: "\\)", display: false },
	{ left: "\\[", right: "\\]", display: true },
];

export type Literal = { literal: string };

export function literalPieces(text: string): (string | Literal)[] {
	const pieces: (string | Literal)[] = [];
	const unclosed = new Set<string>();
	let plain = "";
	for (let i = 0; i < text.length; ) {
		const escaped = /^\\([$%&#_])/.exec(text.slice(i, i + 2));
		if (escaped !== null) {
			if (plain !== "") pieces.push(plain);
			pieces.push({ literal: escaped[1] as string });
			plain = "";
			i += 2;
			continue;
		}
		const after = mathEnd(text, i, unclosed);
		if (after !== -1) {
			plain += text.slice(i, after);
			i = after;
			continue;
		}
		if (text[i] === "$") {
			if (plain !== "") pieces.push(plain);
			pieces.push({ literal: "$" });
			plain = "";
			i++;
			continue;
		}
		plain += text[i];
		i++;
	}
	if (plain !== "") pieces.push(plain);
	return pieces;
}

function mathEnd(text: string, i: number, unclosed: Set<string>): number {
	const math = MATH_DELIMITERS.find((delimiter) =>
		text.startsWith(delimiter.left, i),
	);
	if (math === undefined || unclosed.has(math.left)) return -1;
	const from = i + math.left.length;
	if (math.left === "$" && isPrice(text, from)) return -1;
	const end = closingDelimiter(text, math.right, from);
	if (end === -1) {
		unclosed.add(math.left);
		return -1;
	}
	if (math.left === "$" && isDollarAmount(text, from, end)) return -1;
	return end + math.right.length;
}

// "$5 bill and $x$"
function isPrice(text: string, from: number): boolean {
	if (!/\d/.test(text[from] ?? "")) return false;
	let next = text.indexOf("$", from);
	while (next > 0 && text[next - 1] === "\\")
		next = text.indexOf("$", next + 1);
	return next !== -1 && /\s/.test(text[next - 1] ?? "");
}

// "$5$10" is money
function isDollarAmount(text: string, from: number, end: number): boolean {
	const after = text[end + 1];
	if (after === undefined || !/\d/.test(after)) return false;
	if (!/\d/.test(text[from] ?? "")) return false;
	return !/[\\^_{]/.test(text.slice(from, end));
}

function closingDelimiter(text: string, right: string, from: number): number {
	let end = text.indexOf(right, from);
	while (
		end > 0 &&
		right === "$" &&
		(text[end - 1] === "\\" || /\s/.test(text[end - 1] ?? ""))
	) {
		end = text.indexOf(right, end + 1);
	}
	return end;
}

export function escapePercent(math: string): string {
	return math.replace(/(?<!\\)%/g, "\\%");
}

// tex: source around the children
export type ProseElement = {
	tag: "i" | "em" | "strong" | "code" | "span" | "u" | "sub" | "sup";
	class?: string;
	tex?: { open: string; close: string };
	children: ProseNode[];
};
// Shown text for its TeX
export type TexPiece = { tex: string; shown: string };
export type ProseNode = string | ProseElement | TexPiece;

type ElementKind = Omit<ProseElement, "children" | "tex">;

const PROSE_ELEMENTS: Record<string, ElementKind> = {
	textit: { tag: "i" },
	emph: { tag: "em" },
	textbf: { tag: "strong" },
	texttt: { tag: "code" },
	textsc: { tag: "span", class: "small-caps" },
};

const SOURCE_ELEMENTS: Record<string, ElementKind> = {
	underline: { tag: "u" },
	textsubscript: { tag: "sub" },
	textsuperscript: { tag: "sup" },
	textrm: { tag: "span" },
	textsf: { tag: "span" },
	textnormal: { tag: "span" },
	mbox: { tag: "span" },
	text: { tag: "span" },
	chapter: { tag: "span" },
	section: { tag: "span" },
	subsection: { tag: "span" },
	subsubsection: { tag: "span" },
	paragraph: { tag: "span" },
};

const GROUP_SWITCHES: Record<string, ElementKind> = {
	em: { tag: "em" },
	it: { tag: "i" },
	bf: { tag: "strong" },
	tt: { tag: "code" },
	sc: { tag: "span", class: "small-caps" },
};

// eatsSpace: drops the next space
type TexSymbol = { shown: string; eatsSpace: boolean; isSpace?: true };
const LETTER = (shown: string): TexSymbol => ({ shown, eatsSpace: true });
const WORD = (shown: string): TexSymbol => ({ shown, eatsSpace: false });
// Merges with a neighbouring space
const SPACE = (shown: string): TexSymbol => ({
	shown,
	eatsSpace: true,
	isSpace: true,
});

const SYMBOLS: Record<string, TexSymbol> = {
	ss: LETTER("ß"),
	o: LETTER("ø"),
	O: LETTER("Ø"),
	aa: LETTER("å"),
	AA: LETTER("Å"),
	ae: LETTER("æ"),
	AE: LETTER("Æ"),
	oe: LETTER("œ"),
	OE: LETTER("Œ"),
	l: LETTER("ł"),
	L: LETTER("Ł"),
	i: LETTER("ı"),
	j: LETTER("ȷ"),
	ldots: WORD("…"),
	dots: WORD("…"),
	LaTeX: WORD("LaTeX"),
	TeX: WORD("TeX"),
	S: WORD("§"),
	dag: WORD("†"),
	ddag: WORD("‡"),
	eg: WORD("e.g."),
	ie: WORD("i.e."),
	etal: WORD("et al."),
	textendash: WORD("–"),
	textemdash: WORD("—"),
	textasciitilde: WORD("~"),
	item: LETTER("• "),
	thinspace: LETTER("\u202f"),
	newline: SPACE(" "),
	quad: SPACE(" "),
	qquad: SPACE(" "),
	enspace: SPACE(" "),
	xspace: SPACE(" "),
};

const LIST_ENVIRONMENTS = new Set(["itemize", "enumerate", "description"]);

const CONTROL_SPACES: Record<string, string> = {
	",": "\u202f",
	";": " ",
	":": " ",
	" ": " ",
	"!": "",
	"@": "",
	"/": "",
};

const COMBINING: Record<string, string> = {
	"'": "\u0301",
	"`": "\u0300",
	"^": "\u0302",
	'"': "\u0308",
	"~": "\u0303",
	"=": "\u0304",
	".": "\u0307",
	u: "\u0306",
	v: "\u030c",
	H: "\u030b",
	c: "\u0327",
	k: "\u0328",
	r: "\u030a",
};

// Shown as math outside dollars
const MATH_COMMANDS = new Set(
	(
		"alpha beta gamma delta epsilon varepsilon eps zeta eta theta vartheta " +
		"iota kappa lambda mu nu xi pi rho sigma tau upsilon phi varphi chi psi " +
		"omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega " +
		"approx sim simeq cong equiv propto times cdot cdots ldotp pm mp div " +
		"leq geq le ge neq ne ll gg in notin subset subseteq supset cup cap " +
		"to rightarrow leftarrow Rightarrow Leftarrow leftrightarrow mapsto " +
		"infty partial nabla sum prod int sqrt frac mathbb mathcal mathbf " +
		"mathrm mathit mathsf mathfrak boldsymbol hat tilde bar vec ell log " +
		"exp ln min max argmin argmax circ ast star dagger mid uparrow " +
		"downarrow lfloor rfloor lceil rceil langle rangle forall exists"
	).split(" "),
);

const URL_OR_DOI = /https?:\/\/\S+|(?<![\w.])10\.\d{4,9}\/\S+/g;
const TEX_START = /[\\{~`$'"-]/g;
const WORD_NAME = /[a-zA-Z]+/y;
const SPACES = /\s*/y;
const BLANKS = /[ \t]*/y;
const CITE_OPTIONS = /(?:\s*\[[^\]]{0,200}\])*/y;
const CITATIONS = new Set(["cite", "citep", "citet"]);
const DOTLESS = /\\[ij](?![a-zA-Z])/y;
const SINGLE_QUOTE_END = /[^`\n]{1,80}?'(?!\p{L})/uy;
const GROUP_SWITCH = /\\(?:em|it|bf|tt|sc)(?![a-zA-Z])\s*/y;
const COLOR_SWITCH = /\\color\{[^{}]*\}\s*/y;
// Like {\"o} or {\mathbb{R}}
const ONE_COMMAND_GROUP_MAX = 40;

// ends: each brace group's end
type Scan = {
	depth: number;
	ends: Int32Array;
	closers: Map<number, TexPiece>;
	openQuoteUntil: number;
	noTicksCloser: boolean;
	noStraightCloser: boolean;
};
type Found = { node: ProseNode | null; end: number };

function newScan(text: string, depth: number): Scan {
	const ends = new Int32Array(text.length).fill(-1);
	const opens: number[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "\\") i++;
		else if (text[i] === "{") opens.push(i);
		else if (text[i] === "}") {
			const open = opens.pop();
			if (open !== undefined) ends[open] = i + 1;
		}
	}
	return {
		depth,
		ends,
		closers: new Map(),
		openQuoteUntil: -1,
		noTicksCloser: false,
		noStraightCloser: false,
	};
}

function groupEnd(scan: Scan, open: number): number {
	return scan.ends[open] ?? -1;
}

function stickyEnd(pattern: RegExp, text: string, at: number): number {
	pattern.lastIndex = at;
	return pattern.test(text) ? pattern.lastIndex : -1;
}

export function proseNodes(text: string, depth: number): ProseNode[] {
	if (depth >= 32) return [text];
	const scan = newScan(text, depth);
	const nodes: ProseNode[] = [];
	const unclosed = new Set<string>();
	const addresses = Array.from(text.matchAll(URL_OR_DOI), (match) => ({
		start: match.index,
		end: match.index + match[0].length,
	}));
	let next = 0;
	let plain = "";
	for (let i = 0; i < text.length; ) {
		while ((addresses[next]?.start ?? text.length) < i) next++;
		const address = addresses[next];
		TEX_START.lastIndex = i;
		const texStart = TEX_START.exec(text)?.index ?? text.length;
		const stop = Math.min(texStart, address?.start ?? text.length);
		if (stop > i) {
			plain += text.slice(i, stop);
			i = stop;
			continue;
		}
		let end = address?.start === i ? address.end : -1;
		if (end === -1) end = mathEnd(text, i, unclosed);
		if (end !== -1) {
			plain += text.slice(i, end);
			i = end;
			continue;
		}
		const found = texAt(text, i, scan);
		if (found === null) {
			plain += text[i];
			i++;
			continue;
		}
		if (found.node === null) plain += text.slice(i, found.end);
		else {
			if (plain !== "") nodes.push(plain);
			plain = "";
			nodes.push(found.node);
		}
		i = found.end;
	}
	if (plain !== "") nodes.push(plain);
	return nodes;
}

function texAt(text: string, i: number, scan: Scan): Found | null {
	const closer = scan.closers.get(i);
	if (closer !== undefined) return { node: closer, end: i + closer.tex.length };
	switch (text[i]) {
		case "\\":
			return commandAt(text, i, scan);
		case "{":
			return groupAt(text, i, scan);
		case "~":
			return tieAt(text, i);
		case "-":
			return dashAt(text, i);
		case "`":
			return quoteAt(text, i, scan);
		default:
			return null;
	}
}

function piece(text: string, from: number, end: number, shown: string): Found {
	return { node: { tex: text.slice(from, end), shown }, end };
}

function tieAt(text: string, i: number): Found | null {
	const spaced = /\s/;
	const before = text[i - 1];
	const after = text[i + 1];
	if (before === undefined || after === undefined) return null;
	if (spaced.test(before) || spaced.test(after)) return null;
	// "(~100K" and "1~2" mean about
	if (/[([{]/.test(before) || /\d\d/.test(before + after)) return null;
	return piece(text, i, i + 1, "\u00a0");
}

function dashAt(text: string, i: number): Found | null {
	if (text.startsWith("---", i)) return piece(text, i, i + 3, "—");
	if (text.startsWith("--", i)) return piece(text, i, i + 2, "–");
	return null;
}

function quoteAt(text: string, i: number, scan: Scan): Found | null {
	if (text.startsWith("``", i)) {
		const close = i < scan.openQuoteUntil ? -1 : doubleCloser(text, i, scan);
		if (close === -1) return { node: null, end: i + 2 };
		const tex = text.startsWith("''", close) ? "''" : '"';
		scan.closers.set(close, { tex, shown: "”" });
		scan.openQuoteUntil = close;
		return piece(text, i, i + 2, "“");
	}
	const end = stickyEnd(SINGLE_QUOTE_END, text, i + 1);
	if (end === -1) return null;
	scan.closers.set(end - 1, { tex: "'", shown: "’" });
	return piece(text, i, i + 1, "‘");
}

// ``x'' or ``x"
function doubleCloser(text: string, i: number, scan: Scan): number {
	const ticks = scan.noTicksCloser ? -1 : text.indexOf("''", i + 2);
	if (ticks === -1) scan.noTicksCloser = true;
	const straight = scan.noStraightCloser ? -1 : text.indexOf('"', i + 2);
	if (straight === -1) scan.noStraightCloser = true;
	if (ticks === -1 || straight === -1) return Math.max(ticks, straight);
	return Math.min(ticks, straight);
}

function commandAt(text: string, i: number, scan: Scan): Found | null {
	const next = text[i + 1];
	if (next === undefined) return null;
	if (next === "\\") return symbolAt(text, i, SPACE(" "), i + 2);
	if (next === "{" || next === "}") return piece(text, i, i + 2, next);
	const space = CONTROL_SPACES[next];
	if (space !== undefined) return piece(text, i, i + 2, space);
	if (Object.hasOwn(COMBINING, next) && !/[a-zA-Z]/.test(next))
		return accentAt(text, i, next, i + 2, scan) ?? { node: null, end: i + 2 };
	const nameEnd = stickyEnd(WORD_NAME, text, i + 1);
	if (nameEnd === -1) return { node: null, end: i + 2 };
	return wordCommandAt(text, i, text.slice(i + 1, nameEnd), nameEnd, scan);
}

function wordCommandAt(
	text: string,
	i: number,
	name: string,
	nameEnd: number,
	scan: Scan,
): Found {
	if (Object.hasOwn(COMBINING, name)) {
		const accented = accentAt(text, i, name, nameEnd, scan);
		if (accented !== null) return accented;
	}
	if (Object.hasOwn(SYMBOLS, name))
		return symbolAt(text, i, SYMBOLS[name] as TexSymbol, nameEnd);
	if (MATH_COMMANDS.has(name)) {
		const end = mathCommandEnd(text, nameEnd, scan);
		return piece(text, i, end, `\\(${text.slice(i, end)}\\)`);
	}
	let starred = text[nameEnd] === "*" ? nameEnd + 1 : nameEnd;
	if (CITATIONS.has(name)) starred = stickyEnd(CITE_OPTIONS, text, starred);
	const open = stickyEnd(SPACES, text, starred);
	if (text[open] !== "{") return { node: null, end: nameEnd };
	return argumentCommandAt(text, i, name, open, scan);
}

function argumentCommandAt(
	text: string,
	i: number,
	name: string,
	open: number,
	scan: Scan,
): Found {
	const end = groupEnd(scan, open);
	if (end === -1) return { node: null, end: text.length };
	const old = Object.hasOwn(PROSE_ELEMENTS, name)
		? PROSE_ELEMENTS[name]
		: undefined;
	if (old !== undefined) {
		const children = contentNodes(text.slice(open + 1, end - 1), old, scan);
		return { node: { ...old, children }, end };
	}
	const kind = Object.hasOwn(SOURCE_ELEMENTS, name)
		? SOURCE_ELEMENTS[name]
		: undefined;
	if (kind !== undefined) return wrapped(text, i, open + 1, end, kind, scan);
	switch (name) {
		case "textcolor": {
			const wordsEnd = text[end] === "{" ? groupEnd(scan, end) : -1;
			if (wordsEnd === -1) return { node: null, end };
			return wrapped(text, i, end + 1, wordsEnd, { tag: "span" }, scan);
		}
		case "cite":
		case "citep":
		case "citet":
			return piece(text, i, end, `[${text.slice(open + 1, end - 1)}]`);
		case "footnote": {
			const before = text[i - 1];
			const opening = before === undefined || /\s/.test(before) ? "(" : " (";
			const children: ProseNode[] = [
				{ tex: "", shown: opening },
				...proseNodes(text.slice(open + 1, end - 1), scan.depth + 1),
				{ tex: "", shown: ")" },
			];
			const tex = { open: text.slice(i, open + 1), close: "}" };
			return { node: { tag: "span", tex, children }, end };
		}
		case "begin":
		case "end":
			if (!LIST_ENVIRONMENTS.has(text.slice(open + 1, end - 1)))
				return { node: null, end };
			return piece(text, i, end, "");
		case "label":
		case "vspace":
			return piece(text, i, end, "");
		case "hspace":
			return piece(text, i, end, " ");
		default:
			return { node: null, end };
	}
}

function contentNodes(
	content: string,
	kind: ElementKind,
	scan: Scan,
): ProseNode[] {
	if (kind.tag === "code") return [content];
	return proseNodes(content, scan.depth + 1);
}

function wrapped(
	text: string,
	i: number,
	contentStart: number,
	end: number,
	kind: ElementKind,
	scan: Scan,
): Found {
	const content = text.slice(contentStart, end - 1);
	const children = contentNodes(content, kind, scan);
	const tex = { open: text.slice(i, contentStart), close: "}" };
	return { node: { ...kind, tex, children }, end };
}

function symbolAt(
	text: string,
	i: number,
	symbol: TexSymbol,
	nameEnd: number,
): Found {
	let end = nameEnd;
	const braces = text.startsWith("{}", end);
	if (braces) end += 2;
	if (symbol.eatsSpace && (!braces || symbol.isSpace))
		end = stickyEnd(BLANKS, text, end);
	if (symbol.shown.endsWith(".") && text[end] === ".") end++;
	const afterSpace = i === 0 || /\s/.test(text[i - 1] ?? "");
	const shown = symbol.isSpace && afterSpace ? "" : symbol.shown;
	return piece(text, i, end, shown);
}

function accentAt(
	text: string,
	i: number,
	accent: string,
	after: number,
	scan: Scan,
): Found | null {
	let at = after;
	if (/[a-zA-Z]/.test(accent)) at = stickyEnd(SPACES, text, at);
	const base = accentBase(text, at, scan);
	if (base === null) return null;
	const accented = (base.letter + COMBINING[accent]).normalize("NFC");
	return piece(text, i, base.end, accented);
}

// Dotless \i takes accents
function accentBase(
	text: string,
	at: number,
	scan: Scan,
): { letter: string; end: number } | null {
	if (text[at] === "{") {
		const end = groupEnd(scan, at);
		if (end === -1 || end - at > 4) return null;
		const inner = /^(?:([a-zA-Z])|\\([ij]))$/.exec(text.slice(at + 1, end - 1));
		const letter = inner?.[1] ?? inner?.[2];
		return letter === undefined ? null : { letter, end };
	}
	if (stickyEnd(DOTLESS, text, at) !== -1)
		return {
			letter: text.charAt(at + 1),
			end: stickyEnd(BLANKS, text, at + 2),
		};
	const letter = text[at];
	if (letter === undefined || !/[a-zA-Z]/.test(letter)) return null;
	return { letter, end: at + 1 };
}

function mathCommandEnd(text: string, nameEnd: number, scan: Scan): number {
	let end = nameEnd;
	for (;;) {
		if (text[end] === "{") {
			const after = groupEnd(scan, end);
			if (after === -1) return end;
			end = after;
			continue;
		}
		if (text[end] !== "^" && text[end] !== "_") return end;
		const script = end + 1;
		if (text[script] === "{") {
			const after = groupEnd(scan, script);
			if (after === -1) return end;
			end = after;
		} else if (text[script] === "\\") {
			const word = stickyEnd(WORD_NAME, text, script + 1);
			if (word === -1) return end;
			end = word;
		} else if (text[script] !== undefined && /\S/.test(text[script])) {
			end = script + 1;
		} else return end;
	}
}

function groupAt(text: string, i: number, scan: Scan): Found | null {
	if (text[i + 1] !== "\\") return null;
	const end = groupEnd(scan, i);
	if (end === -1) return null;
	const switchEnd = stickyEnd(GROUP_SWITCH, text, i + 1);
	const kind = GROUP_SWITCHES[text.slice(i + 2, i + 4)];
	if (switchEnd !== -1 && kind !== undefined)
		return wrapped(text, i, switchEnd, end, kind, scan);
	const colorEnd = stickyEnd(COLOR_SWITCH, text, i + 1);
	if (colorEnd !== -1)
		return wrapped(text, i, colorEnd, end, { tag: "span" }, scan);
	if (end - i > ONE_COMMAND_GROUP_MAX) return null;
	const inner = text.slice(i + 1, end - 1);
	const single = commandAt(inner, 0, newScan(inner, scan.depth));
	if (single === null || single.end !== inner.length) return null;
	const node = single.node;
	if (!isTexPiece(node)) return null;
	if (!node.shown.startsWith("\\(")) return piece(text, i, end, node.shown);
	return piece(text, i, end, `\\(${text.slice(i, end)}\\)`);
}

export function isTexPiece(node: ProseNode | null): node is TexPiece {
	return typeof node === "object" && node !== null && "shown" in node;
}

export function texLinkPieces(text: string): TextPiece[] {
	const pieces: TextPiece[] = [];
	let plainStart = 0;
	let from = 0; // next search position
	for (;;) {
		const found = /\\(href|url)\{/.exec(text.slice(from));
		if (found === null) break;
		const start = from + found.index;
		const command = texLinkAt(text, start, found[1] === "href");
		if (command === null) {
			from = start + found[0].length;
			continue;
		}
		let cutFrom = start;
		let cutTo = command.end;
		const doubled =
			text.startsWith("$$", start - 2) && text.startsWith("$$", cutTo);
		const single =
			text[start - 1] === "$" &&
			text[start - 2] !== "$" &&
			text[cutTo] === "$" &&
			text[cutTo + 1] !== "$";
		if (doubled) {
			cutFrom -= 2;
			cutTo += 2;
		} else if (single) {
			cutFrom--;
			cutTo++;
		}
		if (cutFrom > plainStart)
			pieces.push({ text: text.slice(plainStart, cutFrom) });
		const href = safeUrl(command.address);
		if (href === null) pieces.push({ text: command.words });
		else pieces.push({ text: command.words, href: href });
		plainStart = cutTo;
		from = cutTo;
	}
	if (plainStart < text.length) pieces.push({ text: text.slice(plainStart) });
	return pieces;
}

function texLinkAt(
	text: string,
	start: number,
	hasWords: boolean,
): { address: string; words: string; end: number } | null {
	const first = braceGroup(text, text.indexOf("{", start));
	if (first === null) return null;
	const address = first.content.replace(/\\([#$%&~_^{}])/g, "$1");
	if (!hasWords) return { address: address, words: address, end: first.end };
	if (text[first.end] !== "{") return null;
	const second = braceGroup(text, first.end);
	if (second === null) return null;
	return { address: address, words: second.content, end: second.end };
}

function braceGroup(
	text: string,
	open: number,
): { content: string; end: number } | null {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "\\") i++;
		else if (text[i] === "{") depth++;
		else if (text[i] === "}") {
			depth--;
			if (depth === 0) return { content: text.slice(open + 1, i), end: i + 1 };
		}
	}
	return null;
}

export function linkPieces(text: string): TextPiece[] {
	const pieces: TextPiece[] = [];
	let plainStart = 0;
	for (const match of text.matchAll(LINK_PATTERN)) {
		const address = match[1];
		const doiPrefix = match[2];
		const doi = match[3];
		let start = match.index;
		let shown = "";
		let href = "";
		if (address !== undefined) {
			shown = trimAddress(address);
			href = shown;
			if (!/^https?:\/\/./i.test(shown)) continue;
		} else if (doiPrefix !== undefined && doi !== undefined) {
			start += doiPrefix.length;
			shown = trimAddress(doi);
			href = `https://doi.org/${shown}`;
			if (!/^10\.\d{4,9}\/./.test(shown)) continue;
		}
		if (start > plainStart)
			pieces.push({ text: text.slice(plainStart, start) });
		pieces.push({ text: shown, href: href });
		plainStart = start + shown.length;
	}
	if (plainStart < text.length) pieces.push({ text: text.slice(plainStart) });
	return pieces;
}

const ENTRY_NAMES: Record<string, string> = {
	paper: "paper",
	news: "news item",
	article: "article",
	report: "report",
};

export function discussText(entry: Entry): string {
	const name = ENTRY_NAMES[entry.type] || "entry";
	return (
		`${referenceText(entry)}\n\n` +
		`I want to discuss this ${name}. Read it first in full. If the liminal space connector is available, look this ` +
		`${name} up there too, to see my comments and takeaways on it. When we're done, ask me for my takeaway in my own ` +
		"words, point out what the discussion settled that my sentence misses, draft one question whose answer " +
		"is my takeaway, and save both with propose_takeaway after I agree."
	);
}

export function discussLink(entry: Entry): string {
	return `https://claude.ai/new?q=${encodeURIComponent(discussText(entry))}`;
}

export function talkLink(entry: Entry): string {
	return `https://chatgpt.com/?q=${encodeURIComponent(discussText(entry))}`;
}

export function httpsUrl(value: unknown): string | null {
	if (typeof value !== "string" || !URL.canParse(value)) return null;
	return value.startsWith("https://") ? value : null;
}

function isPreprint(entry: Entry): boolean {
	const doi = isJsonObject(entry.preprint) ? entry.preprint.doi : undefined;
	return (
		typeof doi === "string" &&
		entry.id.toLowerCase() === `doi:${doi.toLowerCase()}`
	);
}

export function publishedPageOf(entry: Entry): string | null {
	if (entry.type !== "paper") return null;
	const cameraReady = isJsonObject(entry.camera_ready)
		? entry.camera_ready
		: null;
	const ownPage =
		(entry.id.startsWith("doi:") || entry.id.startsWith("url:")) &&
		!isPreprint(entry);
	return httpsUrl(cameraReady?.url) ?? (ownPage ? httpsUrl(entry.url) : null);
}

export function publishedLine(entry: Entry): string | null {
	const address = publishedPageOf(entry);
	if (address === null) return null;
	const cameraReady = isJsonObject(entry.camera_ready)
		? entry.camera_ready
		: null;
	const venue = [cameraReady?.venue, entry.venue, entry.source].find(
		(name) => typeof name === "string" && name !== "",
	);
	let doi: unknown = cameraReady?.doi;
	const isOwnPage = httpsUrl(cameraReady?.url) === null;
	if (typeof doi !== "string" && entry.id.startsWith("doi:") && isOwnPage)
		doi = entry.id.slice("doi:".length);
	const where =
		typeof doi === "string"
			? `doi:${doi}`
			: new URL(address).hostname.replace(/^www\./, "");
	const arxiv = entry.id.startsWith("arxiv:")
		? `arXiv ${entry.id.slice("arxiv:".length)}`
		: null;
	return [entry.type, venue, where, arxiv].filter(Boolean).join(" · ");
}
