import { decodeHTML } from "entities";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { htmlToText } from "../../lib/html.ts";
import { request, sourceLimit } from "../../lib/http.ts";
import type { ListTitle, ReadList, Run } from "../arxiv/search.ts";
import type { ConferenceList, Topic } from "../plan/interests.ts";
import { normaliseTitle, phraseMatches } from "../plan/title-match.ts";

type Download =
	| {
			status: number;
			ok: boolean;
			etag: string | null;
			lastModified: string | null;
			body: string;
			problem?: undefined;
	  }
	| { problem: string; status?: undefined; ok?: undefined; body?: undefined };
type KeptList = {
	etag: string | null;
	lastModified: string | null;
	kept: string;
	titles: ListTitle[];
};

type JsonPaper = { first: number; names: string[] };

export function parseCsv(text: string): string[][] {
	const rows = [];
	let row = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quoted) {
			if (char === '"' && text[i + 1] === '"') {
				field += '"';
				i += 1;
			} else if (char === '"') {
				quoted = false;
			} else {
				field += char;
			}
		} else if (char === '"' && field === "") {
			quoted = true;
		} else if (char === ",") {
			row.push(field);
			field = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && text[i + 1] === "\n") {
				i += 1;
			}
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else {
			field += char;
		}
	}
	if (field !== "" || row.length > 0) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}

function plainText(text: string) {
	return decodeHTML(text).replace(/\s+/g, " ").trim();
}

function htmlText(html: string) {
	return htmlToText(html).replace(/\s+/g, " ").trim();
}

function csvTitles(body: string) {
	const rows = parseCsv(body);
	const header = rows[0];
	if (header === undefined) {
		return [];
	}
	const column = header.map((name) => name.trim()).indexOf("Title");
	if (column === -1) {
		return [];
	}
	const titles = [];
	for (const row of rows.slice(1)) {
		const cell = row[column];
		if (cell !== undefined) {
			titles.push(plainText(cell));
		}
	}
	return titles;
}

// AIES WordPress table rows
function wordpressTitles(body: string, path: string) {
	let column = 1; // second cell
	if (
		path.toLowerCase().includes("poster") ||
		path.toLowerCase().includes("lightning")
	) {
		column = 2; // third cell
	}
	const titles = [];
	for (const table of body.matchAll(
		/<table class="has-fixed-layout"[\s\S]*?<\/table>/g,
	)) {
		for (const row of table[0].matchAll(/<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/g)) {
			const rowContent = row[1] || "";
			const cells = [];
			for (const cell of rowContent.matchAll(
				/<td(?:\s[^>]*)?>([\s\S]*?)<\/td>/g,
			)) {
				cells.push(cell[1] || "");
			}
			const titleCell = cells[column];
			if (titleCell !== undefined) {
				titles.push(htmlText(titleCell));
			}
		}
	}
	return titles;
}

// PETS accepted-list items
function petsTitles(body: string) {
	const titles = [];
	for (const list of body.matchAll(
		/<div class="accepted-list"[^>]*>([\s\S]*?)<\/div>/g,
	)) {
		const listContent = list[1] || "";
		for (const item of listContent.matchAll(/<li(?:\s[^>]*)?>([^<]*)/g)) {
			titles.push(plainText(item[1] || ""));
		}
	}
	return titles;
}

// ACL Jekyll page list
function jekyllTitles(body: string) {
	const start = body.indexOf('<section class="page__content"');
	let end = body.indexOf("</section>", start);
	if (end === -1) {
		end = body.length;
	}
	const titles = [];
	for (const item of body
		.slice(start, end)
		.matchAll(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/g)) {
		const content = item[1] || "";
		const beforeBreak = content.split(/<br/i)[0] || "";
		titles.push(htmlText(beforeBreak));
	}
	return titles;
}

function openReviewId(paperUrl: unknown) {
	if (typeof paperUrl !== "string") {
		return null;
	}
	const match = paperUrl.match(/forum\?id=([^&#\s]+)/);
	if (match === null) {
		return null;
	}
	const id = match[1] || "";
	if (/^\d{4}-/.test(id)) {
		return null;
	}
	return id;
}

// NeurIPS, ICML, ICLR JSON rows
function jsonPapers(body: string) {
	let data: unknown;
	try {
		data = JSON.parse(body);
	} catch {
		return [];
	}
	if (
		data === null ||
		typeof data !== "object" ||
		!("results" in data) ||
		!Array.isArray(data.results)
	) {
		return [];
	}
	const results: unknown[] = data.results;
	const papers: JsonPaper[] = [];
	const byForum = new Map<string, JsonPaper>();
	const byTitle = new Map<string, JsonPaper>();
	const withoutForum: { index: number; name: string }[] = [];
	function addName(paper: JsonPaper, name: string) {
		const key = normaliseTitle(name);
		if (!byTitle.has(key)) {
			byTitle.set(key, paper);
		}
		for (const known of paper.names) {
			if (normaliseTitle(known) === key) {
				return;
			}
		}
		paper.names.push(name);
	}
	for (let index = 0; index < results.length; index++) {
		const row = results[index];
		if (
			row === null ||
			typeof row !== "object" ||
			!("name" in row) ||
			typeof row.name !== "string"
		) {
			continue;
		}
		const name = plainText(row.name);
		if (normaliseTitle(name) === "") {
			continue;
		}
		let paperUrl: unknown;
		if ("paper_url" in row) {
			paperUrl = row.paper_url;
		}
		const forum = openReviewId(paperUrl);
		if (forum === null) {
			withoutForum.push({ index: index, name: name });
			continue;
		}
		let paper = byForum.get(forum);
		if (paper === undefined) {
			paper = { first: index, names: [] };
			byForum.set(forum, paper);
			papers.push(paper);
		}
		addName(paper, name);
	}
	for (const row of withoutForum) {
		let paper = byTitle.get(normaliseTitle(row.name));
		if (paper === undefined) {
			paper = { first: row.index, names: [] };
			papers.push(paper);
		}
		addName(paper, row.name);
	}
	papers.sort((a, b) => a.first - b.first);
	return papers.map((paper) => paper.names);
}

function distinctTitles(titles: string[]) {
	const seen = new Set<string>();
	const distinct = [];
	for (const title of titles) {
		const key = normaliseTitle(title);
		if (key !== "" && !seen.has(key)) {
			seen.add(key);
			distinct.push(title);
		}
	}
	return distinct;
}

export function listTitles(url: string, body: string): ListTitle[] {
	const path = new URL(url).pathname;
	if (path.endsWith(".json")) {
		return jsonPapers(body).map(listTitle);
	}
	if (path.endsWith(".csv")) {
		return distinctTitles(csvTitles(body));
	}
	if (body.includes('<table class="has-fixed-layout"')) {
		return distinctTitles(wordpressTitles(body, path));
	}
	if (body.includes('<div class="accepted-list"')) {
		return distinctTitles(petsTitles(body));
	}
	if (body.includes('<section class="page__content"')) {
		return distinctTitles(jekyllTitles(body));
	}
	return [];
}

function listTitle(names: string[]): ListTitle {
	const firstName = names[0];
	if (names.length === 1 && firstName !== undefined) {
		return firstName;
	}
	return names;
}

function paperNames(title: ListTitle) {
	if (Array.isArray(title)) {
		return title;
	}
	return [title];
}

function unionTitles(keptTitles: ListTitle[], freshTitles: ListTitle[]) {
	const papers: string[][] = [];
	const byName = new Map<string, string[]>();
	function addPaper(names: string[]) {
		let paper: string[] | null = null;
		for (const name of names) {
			const known = byName.get(normaliseTitle(name));
			if (known !== undefined) {
				paper = known;
				break;
			}
		}
		if (paper === null) {
			paper = [];
			papers.push(paper);
		}
		for (const name of names) {
			const key = normaliseTitle(name);
			if (!byName.has(key)) {
				byName.set(key, paper);
				paper.push(name);
			}
		}
	}
	for (const title of keptTitles) {
		addPaper(paperNames(title));
	}
	for (const title of freshTitles) {
		addPaper(paperNames(title));
	}
	return papers.map(listTitle);
}

export async function download(
	url: string,
	headers: Record<string, string>,
	maxBytes: number = CONSTANTS.maxBodyBytes,
): Promise<Download> {
	const answer = await request(url, { headers: headers, maxBytes: maxBytes });
	if ("problem" in answer) {
		return { problem: answer.problem };
	}
	return {
		status: answer.status,
		ok: answer.ok,
		etag: answer.headers.get("etag"),
		lastModified: answer.headers.get("last-modified"),
		body: answer.text(),
	};
}

export function downloadProblem(answer: Download): string {
	if (answer.problem) {
		return answer.problem;
	}
	return `answered HTTP ${answer.status}`;
}

function keptListOf(value: unknown): KeptList | null {
	if (
		value === undefined ||
		value === null ||
		typeof value !== "object" ||
		!("titles" in value) ||
		!Array.isArray(value.titles)
	) {
		return null;
	}
	// Only titles are validated
	return value as KeptList;
}

export async function readLists(
	lists: ConferenceList[],
	keptLists: Record<string, unknown>,
	today: string,
	run: Run,
): Promise<ReadList[]> {
	const read: ReadList[] = [];
	for (const list of lists) {
		const result: ReadList = {
			venue: list.venue,
			url: list.url,
			published: list.published,
			titles: [],
			copyKept: null,
			problem: null,
			matching: [], // Filled in by main
		};
		read.push(result);
		const kept = keptListOf(keptLists[list.url]);
		const headers: Record<string, string> = {};
		if (kept !== null && kept.etag) {
			headers["If-None-Match"] = kept.etag;
		}
		if (kept !== null && kept.lastModified) {
			headers["If-Modified-Since"] = kept.lastModified;
		}

		// biome-ignore lint/performance/noAwaitInLoops: one list at a time, so only one request to a conference site is open
		const answer = await download(list.url, headers, sourceLimit(list.venue));
		if (answer.status === 304 && kept !== null) {
			result.titles = kept.titles;
		} else if (answer.ok) {
			result.titles = listTitles(list.url, answer.body);
			// Unreadable page gives no titles
			if (result.titles.length === 0) {
				console.error(
					`search.ts: no titles found in the ${list.venue} list (${list.url})`,
				);
				run.failed = true;
				if (kept !== null) {
					result.titles = kept.titles;
					result.copyKept = kept.kept;
				}
			} else {
				// Keep old titles, add new
				if (kept !== null) {
					result.titles = unionTitles(kept.titles, result.titles);
				}
				keptLists[list.url] = {
					etag: answer.etag,
					lastModified: answer.lastModified,
					kept: today,
					titles: result.titles,
				};
			}
		} else {
			const problem = downloadProblem(answer);
			console.error(`search.ts: ${list.venue} list ${problem} (${list.url})`);
			run.failed = true;
			if (kept !== null) {
				result.titles = kept.titles;
				result.copyKept = kept.kept;
			} else {
				result.problem = problem;
			}
		}
	}
	return read;
}

function holdsAPhrase(names: string[], topics: Topic[]) {
	return names.some((name) =>
		topics.some((topic) =>
			topic.phrases.some((phrase) => phraseMatches(phrase, name)),
		),
	);
}

export function matchingPapers(
	titles: ListTitle[],
	topics: Topic[],
): string[][] {
	const matching = [];
	for (const title of titles) {
		const names = paperNames(title);
		if (holdsAPhrase(names, topics)) {
			matching.push(names);
		}
	}
	return matching;
}
