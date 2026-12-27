export function safeUrl(url: unknown): string | null {
	const text = String(url || "");
	if (/^https?:\/\//i.test(text)) return text;
	return null;
}

export function httpsUrl(value: unknown): string | null {
	if (typeof value !== "string" || !URL.canParse(value)) return null;
	return value.startsWith("https://") ? value : null;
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
