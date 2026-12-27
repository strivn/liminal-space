import type { JsonObject } from "../../shared/narrow.ts";

export type StoredEntry = JsonObject & {
	id: string;
	type: string;
	title: string;
	published: string;
	url: string;
};

export function arxivPaper(id: string, extra: JsonObject = {}): StoredEntry {
	return {
		id: `arxiv:${id}`,
		type: "paper",
		title: `Fixture paper ${id}`,
		authors: ["Ada Example"],
		published: "2026-10-01",
		source: "arXiv Machine Learning",
		url: `https://arxiv.org/abs/${id}`,
		links: [{ label: "PDF", url: `https://arxiv.org/pdf/${id}` }],
		abstract: "We report what we measured.",
		...extra,
	};
}

export function newsStory(
	n: number | string,
	extra: JsonObject = {},
): StoredEntry {
	const url = `https://example.com/news/${n}`;
	return {
		id: `url:${url}`,
		type: "news",
		title: `Fixture news story ${n}`,
		authors: ["Ada Example"],
		published: "2026-10-04",
		source: "Fixture Times",
		url: url,
		...extra,
	};
}

export function digestText(date: string, entries: unknown[]): string {
	return `digest(${JSON.stringify({ date: date, entries: entries })});`;
}

export function digestLine(date: string, entries: unknown[]): string {
	return `${digestText(date, entries)}\n`;
}

export function entriesOfLine(line: string): JsonObject[] {
	const digest = JSON.parse(line.slice("digest(".length, -");".length));
	return digest.entries;
}
