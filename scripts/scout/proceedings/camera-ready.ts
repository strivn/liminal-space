// Link papers to published versions
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { decodeHTML } from "entities";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import {
	type DigestsFile,
	readDigests,
	writeChangedLines,
} from "../../digests/digests-file.ts";
import { type Fail, failer, REPO } from "../../lib/cli.ts";
import {
	contentsOf,
	htmlToText,
	tagCursor,
	tagsNamed,
} from "../../lib/html.ts";
import { request, sourceLimit } from "../../lib/http.ts";
import { jakartaToday } from "../../lib/run-date.ts";
import { type ProceedingsLine, proceedingsLines } from "../plan/interests.ts";
import {
	matchWords,
	normaliseTitle,
	wordSetsMatch,
} from "../plan/title-match.ts";
import { pagePaper } from "./sites.ts";

const fail: Fail = failer("camera-ready.ts");
const USAGE =
	"usage: node scripts/scout/proceedings/camera-ready.ts <digests file> [--all]";
const INTERESTS_FILE = process.env.INTERESTS_FILE || join(REPO, "interests.md");
// PMLR's file is 14 MB.
const FETCH_TIMEOUT_MS = 90_000;
// Crossref's anonymous limit: 1/s.
const CROSSREF_GAP_MS = Number(process.env.CROSSREF_GAP_MS ?? 1100);

type ProceedingsFormat =
	| "pmlr-bib"
	| "anthology-bib"
	| "proceedings-listing"
	| "popets-index"
	| "oai-pmh"
	| "crossref";

type PublishedPaper = {
	title: string;
	authors: string[];
	url: string;
	doi?: string;
};

function formatOf(fileUrl: string): ProceedingsFormat | null {
	const address = URL.parse(fileUrl);
	if (address === null) return null;
	const host = address.host;
	if (host === "proceedings.mlr.press") return "pmlr-bib";
	if (host === "aclanthology.org") return "anthology-bib";
	if (/^proceedings\.(neurips|iclr|colm)\.cc$/.test(host))
		return "proceedings-listing";
	if (host === "petsymposium.org") return "popets-index";
	if (host === "ojs.aaai.org") return "oai-pmh";
	if (host === "api.crossref.org") return "crossref";
	return null;
}

const BIB_ENTRY_SPLIT = /(?:^|\n)@/;
const BIB_INPROCEEDINGS = /^inproceedings\s*\{/i;
const BIB_FIELD_START = {
	url: /\n\s*url\s*=\s*([{"])/i,
	title: /\n\s*title\s*=\s*([{"])/i,
	doi: /\n\s*doi\s*=\s*([{"])/i,
	author: /\n\s*author\s*=\s*([{"])/i,
} as const;
const BIB_ACCENT = /\\[`'"^~=.uvHckb]\s*\{?([A-Za-z])\}?/g;
const BIB_BRACES = /[{}]/g;
const BIB_SPACES = /\s+/g;
const BIB_AUTHOR_AND = /\s+and\s+/;

// Braces balanced, accents dropped.
function bibField(entry: string, name: keyof typeof BIB_FIELD_START) {
	const start = BIB_FIELD_START[name].exec(entry);
	if (start === null) return "";
	const close = start[1] === "{" ? "}" : '"';
	const valueStart = start.index + start[0].length;
	let end = valueStart;
	if (close === '"') {
		const closeIndex = entry.indexOf('"', valueStart);
		end = closeIndex === -1 ? entry.length : closeIndex;
	} else {
		let depth = 1;
		for (; end < entry.length; end += 1) {
			const char = entry[end];
			if (char === "{") depth += 1;
			else if (char === "}" && --depth === 0) break;
		}
	}
	return entry
		.slice(valueStart, end)
		.replace(BIB_ACCENT, "$1")
		.replace(BIB_BRACES, "")
		.replace(BIB_SPACES, " ")
		.trim();
}

function bibAuthors(field: string) {
	return field
		.split(BIB_AUTHOR_AND)
		.map((name) => {
			const [surname, given] = name.split(",").map((part) => part.trim());
			return given ? `${given} ${surname}` : (surname ?? "");
		})
		.filter((name) => name !== "");
}

function readBib(body: string) {
	const papers: PublishedPaper[] = [];
	for (const entry of body.split(BIB_ENTRY_SPLIT).slice(1)) {
		if (!BIB_INPROCEEDINGS.test(entry)) continue;
		const url = bibField(entry, "url");
		const title = bibField(entry, "title");
		if (!title || !url) continue;
		const doi = bibField(entry, "doi");
		papers.push({
			title: title,
			authors: bibAuthors(bibField(entry, "author")),
			url: url,
			...(doi && { doi }),
		});
	}
	return papers;
}

const LISTING_LINK = /^<a title="paper title" href="([^"]+)">$/;
const LISTING_AUTHORS = '<span class="paper-authors">';

function readListing(body: string, fileUrl: string) {
	const papers: PublishedPaper[] = [];
	const next = tagCursor(tagsNamed(body, ["a", "span"]));
	for (;;) {
		const link = next((tag) => LISTING_LINK.test(tag.text));
		const linkEnd = next(
			(tag, after) =>
				tag.text === "</a>" &&
				after?.text === LISTING_AUTHORS &&
				body.slice(tag.end, after.start).trim() === "",
		);
		const names = next(() => true);
		const namesEnd = next((tag) => tag.text === "</span>");
		if (!link || !linkEnd || !names || !namesEnd) return papers;
		const href = LISTING_LINK.exec(link.text)?.[1] ?? "";
		const url = URL.parse(decodeHTML(href), fileUrl)?.href;
		if (url === undefined) continue;
		papers.push({
			title: htmlToText(body.slice(link.end, linkEnd.start)).trim(),
			authors: htmlToText(body.slice(names.end, namesEnd.start))
				.split(",")
				.map((name) => name.trim())
				.filter((name) => name !== ""),
			url: url,
		});
	}
}

const POPETS_LINK = /^<a href="([^"]+\.php)">$/;

// Title link, then italic authors
function readPopets(body: string, fileUrl: string) {
	const papers: PublishedPaper[] = [];
	const next = tagCursor(tagsNamed(body, ["b", "a", "i"]));
	for (;;) {
		const bold = next(
			(tag, after) =>
				tag.text === "<b>" &&
				after?.start === tag.end &&
				POPETS_LINK.test(after.text),
		);
		const link = next(() => true);
		const linkEnd = next(
			(tag, after) =>
				tag.text === "</a>" &&
				after?.text === "</b>" &&
				after.start === tag.end,
		);
		const names = next((tag) => tag.text === "<i>");
		const namesEnd = next((tag) => tag.text === "</i>");
		if (!bold || !link || !linkEnd || !names || !namesEnd) return papers;
		const href = POPETS_LINK.exec(link.text)?.[1] ?? "";
		const url = URL.parse(decodeHTML(href), fileUrl)?.href;
		if (url === undefined) continue;
		papers.push({
			title: htmlToText(body.slice(link.end, linkEnd.start)).trim(),
			authors: htmlToText(body.slice(names.end, namesEnd.start))
				.replace(/\([^)]*\)/g, "")
				.split(",")
				.map((name) => name.trim())
				.filter((name) => name !== ""),
			url: url,
		});
	}
}

function readOai(body: string) {
	const papers: PublishedPaper[] = [];
	for (const record of body.split("<record>").slice(1)) {
		const title = contentsOf(record, "dc:title")[0];
		const page = [
			...record.matchAll(/<dc:identifier>(https:[^<]+)<\/dc:identifier>/g),
		]
			.map((match) => decodeHTML(match[1] ?? ""))
			.find((url) => /\/article\/view\/\d+$/.test(url));
		if (!title || !page) continue;
		const authors = [...record.matchAll(/<dc:creator>([^<]*)<\/dc:creator>/g)]
			.map((match) => decodeHTML(match[1] ?? "").trim())
			.map((name) => {
				const [surname, given] = name.split(",").map((part) => part.trim());
				return given ? `${given} ${surname}` : (surname ?? "");
			});
		papers.push({
			title: decodeHTML(title).trim(),
			authors: authors,
			url: page,
		});
	}
	return papers;
}

function readCrossref(body: string) {
	let answer: unknown;
	try {
		answer = JSON.parse(body);
	} catch {
		return [];
	}
	if (!isJsonObject(answer) || !isJsonObject(answer.message)) return [];
	const items = Array.isArray(answer.message.items)
		? answer.message.items
		: [answer.message];
	const papers: PublishedPaper[] = [];
	for (const item of items) {
		if (!isJsonObject(item) || typeof item.DOI !== "string") continue;
		const title = Array.isArray(item.title) ? item.title[0] : null;
		if (typeof title !== "string") continue;
		const authors = Array.isArray(item.author) ? item.author : [];
		papers.push({
			title: htmlToText(title).trim(),
			authors: authors
				.filter(isJsonObject)
				.map((author) => `${author.given ?? ""} ${author.family ?? ""}`.trim()),
			url: `https://doi.org/${item.DOI}`,
			doi: item.DOI,
		});
	}
	return papers;
}

export function readProceedings(
	format: ProceedingsFormat,
	body: string,
	fileUrl: string,
): PublishedPaper[] {
	if (format === "pmlr-bib" || format === "anthology-bib") return readBib(body);
	if (format === "proceedings-listing") return readListing(body, fileUrl);
	if (format === "popets-index") return readPopets(body, fileUrl);
	if (format === "oai-pmh") return readOai(body);
	return readCrossref(body);
}

function nameWords(name: string) {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.split(/[^\p{L}]+/u)
		.filter((word) => word !== "");
}

type IndexedPublishedPaper = {
	paper: PublishedPaper;
	normalisedTitle: string;
	titleWords: Set<string>;
	authorWords: Set<string>;
};

type PublishedIndex = {
	exactByTitle: Map<string, IndexedPublishedPaper[]>;
	byAuthorWord: Map<string, IndexedPublishedPaper[]>;
};

export function buildPublishedIndex(
	published: PublishedPaper[],
): PublishedIndex {
	const exactByTitle = new Map<string, IndexedPublishedPaper[]>();
	const byAuthorWord = new Map<string, IndexedPublishedPaper[]>();
	for (const paper of published) {
		const normalisedTitle = normaliseTitle(paper.title);
		const titleWords = matchWords(paper.title);
		const authorWords = new Set(paper.authors.flatMap(nameWords));
		const entry: IndexedPublishedPaper = {
			paper,
			normalisedTitle,
			titleWords,
			authorWords,
		};
		const exactBucket = exactByTitle.get(normalisedTitle);
		if (exactBucket !== undefined) {
			exactBucket.push(entry);
		} else {
			exactByTitle.set(normalisedTitle, [entry]);
		}
		for (const word of authorWords) {
			const authorBucket = byAuthorWord.get(word);
			if (authorBucket !== undefined) {
				authorBucket.push(entry);
			} else {
				byAuthorWord.set(word, [entry]);
			}
		}
	}
	return { exactByTitle, byAuthorWord };
}

// Exact title first, then close.
export function matchPublished(
	paper: { title: string; authors: string[] },
	published: PublishedPaper[] | PublishedIndex,
): PublishedPaper | null {
	if (paper.authors.length === 0) return null;
	const firstSurname = nameWords(paper.authors[0] ?? "").at(-1);
	if (firstSurname === undefined) return null;
	const index = Array.isArray(published)
		? buildPublishedIndex(published)
		: published;
	const exactBucket = index.exactByTitle.get(normaliseTitle(paper.title));
	if (exactBucket !== undefined) {
		for (const entry of exactBucket) {
			if (entry.authorWords.has(firstSurname)) return entry.paper;
		}
	}
	const firstBucket = index.byAuthorWord.get(firstSurname);
	if (firstBucket === undefined) return null;
	let candidates = firstBucket;
	let otherSurname: string | undefined;
	if (paper.authors.length >= 2) {
		const secondSurname = nameWords(paper.authors[1] ?? "").at(-1);
		if (secondSurname === undefined) return null;
		const secondBucket = index.byAuthorWord.get(secondSurname);
		if (secondBucket === undefined) return null;
		if (secondBucket.length < firstBucket.length) {
			candidates = secondBucket;
			otherSurname = firstSurname;
		} else {
			otherSurname = secondSurname;
		}
	}
	const paperWords = matchWords(paper.title);
	if (paperWords.size === 0) return null;
	for (const entry of candidates) {
		if (otherSurname !== undefined && !entry.authorWords.has(otherSurname)) {
			continue;
		}
		if (wordSetsMatch(paperWords, entry.titleWords)) {
			return entry.paper;
		}
	}
	return null;
}

// Put the year last
function editionOf(venue: string) {
	const year = venue.match(/\b(?:19|20)\d\d\b/)?.[0];
	if (year === undefined) return null;
	const name = venue.replace(year, "").replace(/\s+/g, " ").trim();
	return `${name} ${year}`;
}

function isPublishedAddress(url: string, fileUrl: string) {
	const page = URL.parse(url);
	const file = URL.parse(fileUrl);
	if (page === null || file === null || page.protocol !== "https:")
		return false;
	if (page.username || page.password) return false;
	if (formatOf(fileUrl) === "crossref") return page.host === "doi.org";
	return page.host === file.host;
}

function inContainer(body: string, container: string) {
	let answer: unknown;
	try {
		answer = JSON.parse(body);
	} catch {
		return "";
	}
	if (!isJsonObject(answer) || !isJsonObject(answer.message)) return body;
	const items = Array.isArray(answer.message.items) ? answer.message.items : [];
	answer.message.items = items.filter(
		(item) =>
			isJsonObject(item) &&
			Array.isArray(item["container-title"]) &&
			item["container-title"][0] === container,
	);
	return JSON.stringify(answer);
}

type Target = { entry: JsonObject; index: number; edition: string | null };

function targetsIn(read: DigestsFile, all: boolean) {
	const today = jakartaToday();
	const targets: Target[] = [];
	for (const { index, digest } of read.digests) {
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) continue;
		if (!all && digest.date !== today) continue;
		for (const entry of digest.entries) {
			if (!isJsonObject(entry) || entry.type !== "paper") continue;
			if (entry.camera_ready !== undefined) continue;
			if (typeof entry.venue !== "string") {
				if (!all) targets.push({ entry, index, edition: null });
				continue;
			}
			const edition = editionOf(entry.venue);
			if (edition !== null) targets.push({ entry, index, edition });
		}
	}
	return targets;
}

const WAIT_DAYS = 8 * 7;

function overdueIn(read: DigestsFile) {
	const limit = Date.parse(jakartaToday()) - WAIT_DAYS * 86_400_000;
	const overdue: string[] = [];
	for (const { digest } of read.digests) {
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) continue;
		if (Date.parse(String(digest.date)) >= limit) continue;
		for (const entry of digest.entries) {
			if (!isJsonObject(entry) || entry.type !== "paper") continue;
			if (typeof entry.venue !== "string" || entry.camera_ready !== undefined)
				continue;
			overdue.push(`${entry.id} (${entry.venue})`);
		}
	}
	return overdue;
}

async function popetsDoi(pageUrl: string) {
	const page = await fetchText(pageUrl, "PETS");
	if (page.text === undefined) return undefined;
	return pagePaper(page.text, pageUrl)?.doi ?? undefined;
}

async function fetchText(url: string, venue: string) {
	const base = process.env.PROCEEDINGS_BASE;
	const address = new URL(url);
	const from = base
		? new URL(address.pathname + address.search, base)
		: address;
	const answer = await request(from.href, {
		timeoutMs: FETCH_TIMEOUT_MS,
		maxBytes: sourceLimit(venue),
	});
	if ("problem" in answer) return { problem: answer.problem };
	if (!answer.ok) return { problem: `answered HTTP ${answer.status}` };
	return { text: answer.text() };
}

async function main(args: string[]) {
	const [file, flag] = args;
	if (!file || (flag !== undefined && flag !== "--all") || args.length > 2) {
		fail(USAGE);
	}
	if (!existsSync(file)) fail(`${file} doesn't exist`);
	const lines = proceedingsLines(readFileSync(INTERESTS_FILE, "utf8"));
	const read = readDigests(file, (line, problem) =>
		fail(`line ${line} of ${file} ${problem}`),
	);
	const targets = targetsIn(read, flag === "--all");
	const unnamed = new Set<string>();
	const unread = new Set<string>();
	const changed = new Set<number>();
	// One fetch per file
	const listed = new Map<string, Promise<PublishedIndex | null>>();
	let crossrefTurn: Promise<unknown> = Promise.resolve();
	const fetchInTurn = (url: string, line: ProceedingsLine) => {
		if (formatOf(line.url) !== "crossref") return fetchText(url, line.venue);
		const answer = crossrefTurn.then(() => fetchText(url, line.venue));
		crossrefTurn = answer.then(() => pause(CROSSREF_GAP_MS));
		return answer;
	};
	const papersAt = (line: ProceedingsLine, url: string) => {
		const known =
			listed.get(url) ??
			fetchInTurn(url, line).then((body) => {
				const format = formatOf(line.url);
				if (body.text === undefined || format === null) {
					unread.add(`${line.url} not read: ${body.problem}`);
					return null;
				}
				const text = line.container
					? inContainer(body.text, line.container)
					: body.text;
				return buildPublishedIndex(readProceedings(format, text, line.url));
			});
		listed.set(url, known);
		return known;
	};
	const matches = await Promise.all(
		targets.map(async (target) => {
			const own =
				target.edition === null
					? lines
					: lines.filter((line) => line.venue === target.edition);
			if (own.length === 0) {
				if (target.edition !== null) unnamed.add(target.edition);
				return null;
			}
			const title = String(target.entry.title);
			const authors = Array.isArray(target.entry.authors)
				? target.entry.authors.map(String)
				: [];
			const lists = await Promise.all(
				own.map((line) =>
					papersAt(
						line,
						formatOf(line.url) === "crossref"
							? `${line.url}&query.bibliographic=${encodeURIComponent(title)}&rows=5`
							: line.url,
					),
				),
			);
			for (const [i, papers] of lists.entries()) {
				const line = own[i];
				if (papers === null || line === undefined) continue;
				const found = matchPublished({ title, authors }, papers);
				if (found !== null && isPublishedAddress(found.url, line.url)) {
					return { target, found, line };
				}
			}
			return null;
		}),
	);
	const dois = await Promise.all(
		matches.map((match) => {
			if (match === null) return undefined;
			if (match.found.doi || formatOf(match.line.url) !== "popets-index")
				return match.found.doi;
			return popetsDoi(match.found.url);
		}),
	);
	let filled = 0;
	for (const [i, match] of matches.entries()) {
		if (match === null) continue;
		const doi = dois[i];
		match.target.entry.camera_ready = {
			url: match.found.url,
			venue: match.line.venue,
			from: match.line.url,
			...(doi && { doi }),
		};
		changed.add(match.target.index);
		filled += 1;
		console.log(`${match.target.entry.id} ${match.found.url}`);
	}
	if (changed.size > 0) {
		writeChangedLines(file, read, changed, (path, code) =>
			fail(`${path} not written: ${code ?? "unknown error"}`),
		);
	}
	for (const edition of unnamed) {
		console.error(`no proceedings line in interests.md for ${edition}`);
	}
	for (const problem of unread) {
		console.error(`${problem}; its papers wait for the next check`);
	}
	for (const paper of overdueIn(read)) {
		console.log(`no published version after 8 weeks: ${paper}`);
	}
	console.log(`published versions: ${filled} of ${targets.length} papers`);
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
