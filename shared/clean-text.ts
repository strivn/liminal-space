import { decodeHTMLStrict } from "entities";
import { withoutControlCharacters } from "./entry-checks.ts";
import { isJsonObject, type JsonObject } from "./narrow.ts";

export type TextKind = "markup" | "plain";

const MAX_ROUNDS = 5;
const BLOCK_TAGS = [
	"p",
	"br",
	"li",
	"ul",
	"ol",
	"jats:p",
	"jats:sec",
	"jats:list",
	"jats:list-item",
];
const INLINE_TAGS = [
	"i",
	"b",
	"em",
	"strong",
	"u",
	"sub",
	"sup",
	"jats:italic",
	"jats:bold",
	"jats:underline",
	"jats:sc",
	"jats:monospace",
	"jats:sub",
	"jats:sup",
	"jats:ext-link",
];
const TEXT_FIELDS = ["title", "source", "description", "abstract", "comment"];
const OPTIONAL_FIELDS = ["description", "abstract", "comment"];

const ATTRIBUTES = String.raw`(?:\s+[A-Za-z_:][-\w:.]*="[^"<>]*")*\s*`;

function tagPattern(names: string[]) {
	return new RegExp(`</?(?:${names.join("|")})${ATTRIBUTES}/?>`, "gi");
}

const TITLE_ELEMENT = new RegExp(
	`<jats:title${ATTRIBUTES}>[\\s\\S]*?</jats:title\\s*>`,
	"gi",
);
const BLOCK_TAG = tagPattern(BLOCK_TAGS);
const INLINE_TAG = tagPattern(INLINE_TAGS);
// Odd parts are TeX
const TEX = /(\$\$[^$]+\$\$|\$[^$]+\$)/;
const ZERO_WIDTH = /[\u200b\u2060]/g;

function withoutTags(text: string) {
	return text
		.split(TEX)
		.map((part, index) => {
			if (index % 2 === 1) {
				return part;
			}
			return part
				.replace(TITLE_ELEMENT, " ")
				.replace(BLOCK_TAG, " ")
				.replace(INLINE_TAG, "");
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
