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
		"select slot small source span strike strong sub sup template textarea",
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

function element(name: string) {
	return new RegExp(
		String.raw`<${name}${ATTRIBUTES}>([\s\S]*?)</${name}\s*>`,
		"gi",
	);
}

const DROPPED = element("(?:jats:title|script|style)");
const ALTERNATIVES = element("jats:alternatives");
const TEX_MATH = element("jats:tex-math");
const TAG = new RegExp(`</?(${NAME})${ATTRIBUTES}/?>`, "g");
const TEX_DOCUMENT = /\\begin\{document\}([\s\S]*?)\\end\{document\}/;
// Odd parts are TeX
const TEX = /(\$\$[^$]+\$\$|\$[^$]+\$)/;
const ZERO_WIDTH = /[\u200b\u2060]/g;

function texOf(math: string) {
	const tex = (TEX_DOCUMENT.exec(math)?.[1] ?? math).trim();
	if (tex.startsWith("$")) {
		return tex;
	}
	return `$${tex}$`;
}

// TeX over MathML
function withTexFormulas(text: string) {
	return text.replace(ALTERNATIVES, (whole, inside: string) => {
		const math = [...inside.matchAll(TEX_MATH)][0];
		if (math === undefined) {
			return whole;
		}
		return texOf(math[1] ?? "");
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

function withoutTags(text: string) {
	return withTexFormulas(text)
		.split(TEX)
		.map((part, index) => {
			if (index % 2 === 1) {
				return part;
			}
			return part.replace(DROPPED, " ").replace(TAG, tagReplacement);
		})
		.join("");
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
