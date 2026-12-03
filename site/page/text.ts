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
	const end = closingDelimiter(text, math.right, i + math.left.length);
	if (end === -1) {
		unclosed.add(math.left);
		return -1;
	}
	return end + math.right.length;
}

function closingDelimiter(text: string, right: string, from: number): number {
	let end = text.indexOf(right, from);
	while (end > 0 && right === "$" && text[end - 1] === "\\") {
		end = text.indexOf(right, end + 1);
	}
	return end;
}

export function escapePercent(math: string): string {
	return math.replace(/(?<!\\)%/g, "\\%");
}

export type ProseElement = {
	tag: "i" | "em" | "strong" | "code" | "span";
	class?: string;
	children: ProseNode[];
};
export type ProseNode = string | ProseElement;

const PROSE_ELEMENTS: Record<string, Omit<ProseElement, "children">> = {
	textit: { tag: "i" },
	emph: { tag: "em" },
	textbf: { tag: "strong" },
	texttt: { tag: "code" },
	textsc: { tag: "span", class: "small-caps" },
};

export function proseNodes(text: string, depth: number): ProseNode[] {
	if (depth >= 32) return [text];
	const nodes: ProseNode[] = [];
	const unclosed = new Set<string>();
	let plain = "";
	for (let i = 0; i < text.length; ) {
		const after = mathEnd(text, i, unclosed);
		if (after !== -1) {
			plain += text.slice(i, after);
			i = after;
			continue;
		}
		if (text[i] !== "\\") {
			plain += text[i];
			i++;
			continue;
		}
		const command = /^\\([a-zA-Z]+)\s*\{/.exec(text.slice(i));
		if (command === null) {
			plain += text.slice(i, i + 2);
			i += 2;
			continue;
		}
		const from = i + command[0].length;
		let end = from;
		let braces = 1;
		while (end < text.length && braces > 0) {
			if (text[end] === "\\") {
				end += 2;
				continue;
			}
			if (text[end] === "{") braces++;
			if (text[end] === "}") braces--;
			end++;
		}
		const name = command[1] || "";
		const element = Object.hasOwn(PROSE_ELEMENTS, name)
			? PROSE_ELEMENTS[name]
			: undefined;
		if (braces !== 0 || element === undefined) {
			plain += text.slice(i, end);
			i = end;
			continue;
		}
		if (plain !== "") nodes.push(plain);
		plain = "";
		const content = text.slice(from, end - 1);
		if (element.tag === "code") nodes.push({ ...element, children: [content] });
		else nodes.push({ ...element, children: proseNodes(content, depth + 1) });
		i = end;
	}
	if (plain !== "") nodes.push(plain);
	return nodes;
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
