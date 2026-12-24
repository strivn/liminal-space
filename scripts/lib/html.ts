import { decodeHTML } from "entities";

export type Tag = {
	name: string;
	closing: boolean;
	text: string;
	start: number;
	end: number;
};

export function tagsNamed(html: string, names: string[] | null): Tag[] {
	let namePattern = "[A-Za-z][A-Za-z0-9:-]*";
	if (names !== null) {
		namePattern = names.join("|");
	}
	// Name must end there
	const tagStart = new RegExp(`<(/?)(${namePattern})(?![A-Za-z0-9:-])`, "gi");
	const tags: Tag[] = [];
	let unclosed = 0;
	let match = tagStart.exec(html);
	while (match !== null && unclosed < MAX_UNCLOSED) {
		const end = tagEnd(html, tagStart.lastIndex);
		if (end === -1) {
			unclosed += 1;
		} else {
			tags.push({
				name: (match[2] || "").toLowerCase(),
				closing: match[1] === "/",
				text: html.slice(match.index, end),
				start: match.index,
				end: end,
			});
			// Resume after this tag
			tagStart.lastIndex = end;
		}
		match = tagStart.exec(html);
	}
	return tags;
}

const MAX_UNCLOSED = 8;

// Walks the tags once
export function tagCursor(tags: Tag[]) {
	let at = 0;
	return (wanted: (tag: Tag, after: Tag | undefined) => boolean) => {
		while (at < tags.length) {
			const tag = tags[at];
			at += 1;
			if (tag !== undefined && wanted(tag, tags[at])) {
				return tag;
			}
		}
		return undefined;
	};
}

// Opening to next closing tag
export function contentsOf(
	html: string,
	name: string,
	opens: (tag: string) => boolean = () => true,
): string[] {
	const next = tagCursor(tagsNamed(html, [name]));
	const contents: string[] = [];
	for (;;) {
		const open = next((tag) => !tag.closing && opens(tag.text));
		const close = next((tag) => tag.closing);
		if (open === undefined || close === undefined) {
			return contents;
		}
		contents.push(html.slice(open.end, close.start));
	}
}

function tagEnd(html: string, from: number): number {
	let quote = "";
	for (let i = from; i < html.length; i++) {
		const char = html[i];
		if (quote !== "") {
			if (char === quote) {
				quote = "";
			}
		} else if (char === '"' || char === "'") {
			quote = char;
		} else if (char === ">") {
			return i + 1;
		}
	}
	return -1;
}

// Leading space skips data-name
export function attribute(tag: string, name: string) {
	const match = tag.match(
		new RegExp(
			`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`,
			"i",
		),
	);
	if (match === null) {
		return null;
	}
	return match[1] || match[2] || match[3] || "";
}

export function stripTags(html: string, replacement = ""): string {
	let text = "";
	let from = 0;
	while (from < html.length) {
		const open = html.indexOf("<", from);
		const close = open === -1 ? -1 : html.indexOf(">", open);
		if (close === -1) {
			return text + html.slice(from);
		}
		text += html.slice(from, open) + replacement;
		from = close + 1;
	}
	return text;
}

export function between(
	html: string,
	start: string,
	end: string,
): string | null {
	const open = html.indexOf(start);
	if (open === -1) {
		return null;
	}
	const close = html.indexOf(end, open + start.length);
	if (close === -1) {
		return null;
	}
	return html.slice(open + start.length, close);
}

export function htmlToText(html: string): string {
	return decodeHTML(stripTags(html));
}
