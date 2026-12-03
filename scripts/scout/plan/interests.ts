import { splitParts } from "./title-match.ts";

export type Topic = { topic: number; phrases: string[] };
export type ConferenceList = {
	venue: string;
	url: string;
	published: string | null;
};

function sectionLines(markdown: string, name: string) {
	const lines = markdown.split(/\r?\n/);
	const heading = lines.findIndex((line) => line.trim() === `## ${name}`);
	if (heading === -1) {
		return null;
	}
	const section: string[] = [];
	for (const line of lines.slice(heading + 1)) {
		if (line.startsWith("## ")) {
			break;
		}
		section.push(line);
	}
	return section;
}

export function searchPhrases(markdown: string): Topic[] | null {
	return phraseSection(markdown, "Search phrases");
}

export function newsPhrases(markdown: string): Topic[] | null {
	return phraseSection(markdown, "News phrases");
}

function phraseSection(markdown: string, name: string): Topic[] | null {
	const lines = sectionLines(markdown, name);
	if (lines === null) {
		return null;
	}
	const topics = [];
	for (const line of lines) {
		const match = line.trim().match(/^(\d+)\.(\s.*)?$/);
		if (match === null) {
			continue;
		}
		const topic = Number(match[1]);
		const phrases = splitParts(match[2] || "", ",");
		if (phrases.length === 0) {
			console.error(`search.ts: topic ${topic} has no phrases in ${name}`);
			continue;
		}
		topics.push({ topic: topic, phrases: phrases });
	}
	return topics;
}

export function conferenceLists(markdown: string): ConferenceList[] {
	const lists: ConferenceList[] = [];
	const lines = sectionLines(markdown, "Conferences");
	if (lines === null) {
		return lists;
	}
	for (const raw of lines) {
		const line = raw.trim();
		if (!line.startsWith("- ")) {
			continue;
		}
		const match = line.match(/^- ([^:]+):\s+(\S+)(.*)$/);
		let venue = "";
		let url = "";
		let rest = "";
		if (match !== null) {
			venue = match[1] || "";
			url = match[2] || "";
			rest = match[3] || "";
		}
		const isWebAddress =
			(url.startsWith("http://") || url.startsWith("https://")) &&
			URL.canParse(url);
		if (!isWebAddress) {
			console.error(`search.ts: not a web address in Conferences: ${line}`);
			continue;
		}
		let published: string | null = null;
		const date = rest.match(/\(published (\d{4}-\d{2}-\d{2})\)/);
		if (date !== null) {
			published = date[1] || null;
		}
		lists.push({ venue: venue.trim(), url: url, published: published });
	}
	return lists;
}

export type ProceedingsLine = {
	venue: string;
	url: string;
	container: string | null;
};

export function proceedingsLines(markdown: string): ProceedingsLine[] {
	const found: ProceedingsLine[] = [];
	for (const raw of sectionLines(markdown, "Proceedings") ?? []) {
		const match = raw
			.trim()
			.match(/^- ([^:]+):\s+(https:\/\/\S+)(?:\s+\((.+)\))?$/);
		if (match === null || !URL.canParse(match[2] ?? "")) continue;
		found.push({
			venue: (match[1] ?? "").trim(),
			url: match[2] ?? "",
			container: match[3] ?? null,
		});
	}
	return found;
}

function phraseClauses(
	phrases: string[],
	quote: (part: string) => string,
	and: string,
) {
	return phrases.map((phrase) => {
		const parts = splitParts(phrase, "&").map(quote);
		if (parts.length === 1) {
			return parts[0];
		}
		return `(${parts.join(and)})`;
	});
}

export function phrasesQuery(phrases: string[]): string {
	return phraseClauses(phrases, (part) => `abs:"${part}"`, " AND ").join(
		" OR ",
	);
}

export function topicQuery(
	phrases: string[],
	start: string,
	end: string,
): string {
	return `submittedDate:[${start}0000 TO ${end}2359] AND (${phrasesQuery(phrases)})`;
}

export function newsQueries(phrases: string[]): string[] {
	const queries = [];
	const plain = phrases.filter(
		(phrase) => splitParts(phrase, "&").length === 1,
	);
	if (plain.length > 0) {
		queries.push(
			`(${phraseClauses(plain, (part) => `"${part}"`, " ").join(" OR ")})`,
		);
	}
	for (const phrase of phrases) {
		const parts = splitParts(phrase, "&");
		if (parts.length > 1) {
			queries.push(parts.map((part) => `"${part}"`).join(" "));
		}
	}
	return queries;
}

export function cut(text: string, n: number): string {
	// Code points keep emoji whole
	const characters = Array.from(text);
	if (characters.length <= n) {
		return text;
	}
	return `${characters.slice(0, n - 1).join("")}…`;
}
