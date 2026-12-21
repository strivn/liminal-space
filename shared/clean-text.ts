import { decodeHTMLStrict } from "entities";
import { withoutControlCharacters } from "./entry-checks.ts";
import { isJsonObject, type JsonObject } from "./narrow.ts";

export type TextKind = "markup" | "plain";

const MAX_ROUNDS = 5;
const BLOCK_ELEMENTS = new Set(
	[
		"address article aside blockquote body br caption dd details dialog div",
		"dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header",
		"hgroup hr html li main nav ol p pre search section summary table tbody",
		"td tfoot th thead tr ul",
		"jats:disp-quote jats:list jats:list-item jats:p jats:sec",
	]
		.join(" ")
		.split(" "),
);
const INLINE_ELEMENTS = new Set(
	[
		"a abbr acronym area audio b base bdi bdo big button canvas center cite",
		"code col colgroup data datalist del dfn em embed font head i iframe img",
		"input ins kbd label legend link map mark menu meta meter nobr noscript",
		"object optgroup option output picture progress q rp rt ruby s samp",
		"script select slot small source span strike strong style sub sup template",
		"textarea",
		"time title track tt u var video wbr",
		"math mi mn mo ms mtext mspace mrow mfrac msqrt mroot mstyle mpadded",
		"mphantom msub msup msubsup munder mover munderover mtable mtr mtd",
		"semantics annotation",
	]
		.join(" ")
		.split(" "),
);
const TEXT_FIELDS = ["title", "source", "description", "abstract", "comment"];
const OPTIONAL_FIELDS = ["description", "abstract", "comment"];

const ATTRIBUTES = String.raw`(?:\s+[A-Za-z_:][-\w:.]*=(?:"[^"<>]*"|'[^'<>]*'))*\s*`;
const NAME = String.raw`[A-Za-z][\w.-]*(?::[A-Za-z][\w.-]*)?`;

type Element = { start: number; end: number; inside: string };

function opening(names: string) {
	return new RegExp(`<(${names})${ATTRIBUTES}>`, "gi");
}

// indexOf keeps this linear
function* elements(text: string, open: RegExp): Generator<Element> {
	const lower = text.toLowerCase();
	const unclosed = new Set<string>();
	open.lastIndex = 0;
	let match = open.exec(text);
	while (match !== null) {
		const name = (match[1] ?? "").toLowerCase();
		const after = open.lastIndex;
		const close = unclosed.has(name) ? -1 : lower.indexOf(`</${name}`, after);
		const end = close === -1 ? -1 : lower.indexOf(">", close);
		if (end === -1) {
			unclosed.add(name);
		} else {
			yield {
				start: match.index,
				end: end + 1,
				inside: text.slice(after, close),
			};
			open.lastIndex = end + 1;
		}
		match = open.exec(text);
	}
}

function replaceElements(
	text: string,
	open: RegExp,
	replace: (inside: string) => string | null,
) {
	let result = "";
	let from = 0;
	for (const found of elements(text, open)) {
		const replacement = replace(found.inside);
		if (replacement !== null) {
			result += text.slice(from, found.start) + replacement;
			from = found.end;
		}
	}
	return result + text.slice(from);
}

const DROPPED = opening("jats:title|script|style");
const ALTERNATIVES = opening("jats:alternatives");
const TEX_MATH = opening("jats:tex-math");
const TAG = new RegExp(`</?(${NAME})${ATTRIBUTES}/?>`, "g");
const TEX_DOCUMENT = /\\begin\{document\}([\s\S]*?)\\end\{document\}/;
const TEX = /\$\$[^$]+\$\$|\$[^$]+\$/g;
const ZERO_WIDTH = /[\u200b\u2060]/g;

// Prices are not TeX
function isMath(span: string) {
	const inside = span.replace(/^\$+/, "");
	return !/^\d/.test(inside) || /[\\^_{]/.test(inside);
}

function texOf(math: string) {
	const tex = (TEX_DOCUMENT.exec(math)?.[1] ?? math).trim();
	if (tex.startsWith("$")) {
		return tex;
	}
	return `$${tex}$`;
}

// TeX over MathML
function withTexFormulas(text: string) {
	return replaceElements(text, ALTERNATIVES, (inside) => {
		const math = elements(inside, TEX_MATH).next();
		if (math.done) {
			return null;
		}
		return texOf(math.value.inside);
	});
}

function tagReplacement(tag: string, name: string) {
	const lower = name.toLowerCase();
	if (BLOCK_ELEMENTS.has(lower)) {
		return " ";
	}
	if (lower.includes(":") || INLINE_ELEMENTS.has(lower)) {
		return "";
	}
	return tag;
}

function stripped(text: string) {
	return replaceElements(text, DROPPED, () => " ").replace(TAG, tagReplacement);
}

function withoutTags(text: string) {
	const formulas = withTexFormulas(text);
	let result = "";
	let from = 0;
	TEX.lastIndex = 0;
	let match = TEX.exec(formulas);
	while (match !== null) {
		if (isMath(match[0])) {
			result += stripped(formulas.slice(from, match.index)) + match[0];
			from = TEX.lastIndex;
		} else {
			TEX.lastIndex = match.index + 1;
		}
		match = TEX.exec(formulas);
	}
	return result + stripped(formulas.slice(from));
}

export function cleanText(text: string, kind: TextKind): string {
	let current = text;
	for (let round = 0; round < MAX_ROUNDS; round++) {
		let next = decodeHTMLStrict(current);
		if (kind === "markup") {
			next = withoutTags(next);
		}
		if (next === current) {
			break;
		}
		current = next;
	}
	const spaced = current.replace(/\s+/g, " ");
	return withoutControlCharacters(spaced)
		.replace(ZERO_WIDTH, "")
		.replace(/\s+/g, " ")
		.trim();
}

export function cleanEntry(entry: unknown): unknown {
	if (!isJsonObject(entry)) {
		return entry;
	}
	let kind: TextKind = "markup";
	if (typeof entry.id === "string" && entry.id.startsWith("arxiv:")) {
		kind = "plain";
	}
	const cleaned: JsonObject = { ...entry };
	for (const field of TEXT_FIELDS) {
		const value = cleaned[field];
		if (typeof value === "string") {
			cleaned[field] = cleanText(value, kind);
		}
	}
	for (const field of OPTIONAL_FIELDS) {
		if (cleaned[field] === "") {
			delete cleaned[field];
		}
	}
	if (Array.isArray(cleaned.authors)) {
		cleaned.authors = cleaned.authors.map((name) =>
			typeof name === "string" ? cleanText(name, kind) : name,
		);
	}
	return cleaned;
}
