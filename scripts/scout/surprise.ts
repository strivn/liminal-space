// List surprise paper candidates
import { existsSync, readFileSync } from "node:fs";
import { decodeHTML } from "entities";
import { isArxivId } from "../../shared/arxiv-id.ts";
import { readLines } from "../../shared/entry-checks.ts";
import { errorCode, isJsonObject } from "../../shared/narrow.ts";
import { idsInText } from "../digests/digests-file.ts";
import { type Fail, failer } from "../lib/cli.ts";
import CONSTANTS from "../lib/constants.json" with { type: "json" };
import { htmlToText } from "../lib/html.ts";
import { request } from "../lib/http.ts";
import {
	daysBefore,
	jakartaToday,
	runDateProblem,
	takeDateOption,
} from "../lib/run-date.ts";
import { apiFailed, arxivRequest, parseFeed } from "./arxiv/api.ts";
import { crossrefPaper } from "./proceedings/sites.ts";

const fail: Fail = failer("surprise.ts");

const QUANTA_API =
	process.env.QUANTA_API || "https://www.quantamagazine.org/wp-json/wp/v2";
const QUANTA_SITE =
	process.env.QUANTA_SITE || "https://www.quantamagazine.org/";
const NATURE_FEED =
	process.env.NATURE_FEED || "https://www.nature.com/nature.rss";
const NATURE_SITE = process.env.NATURE_SITE || "https://www.nature.com/";
const ARXIV_API = process.env.ARXIV_API || CONSTANTS.arxivApi;
const USAGE =
	"usage: node scripts/scout/surprise.ts [--date YYYY-MM-DD] <digests file>";
const DAYS = 7;
const RECENT_DAYS = 365;
export const PAGE_PAUSE_MS = Number(
	process.env.SURPRISE_PAGE_PAUSE_MS || CONSTANTS.burstDelayMs,
);
const QUANTA_HEADING =
	"quanta (stories from the last 7 days that link a paper, newest first):";
const NATURE_HEADING =
	"nature (news stories from the last 7 days that link a paper, newest first):";

const AI_CATEGORIES = [
	"cs.AI",
	"cs.LG",
	"cs.CL",
	"cs.CV",
	"cs.NE",
	"cs.MA",
	"cs.RO",
	"cs.IR",
	"stat.ML",
];
const AI_JOURNAL =
	/artificial intelligence|machine intelligence|machine learning|neural networks|neural computation|computational linguistics/i;

// arXiv abstract or PDF link
const ARXIV_LINK =
	/(?<![\w.-])(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?(?!\d)/gi;
const DOI_LINK = /^https?:\/\/(?:dx\.)?doi\.org\/(10\.[^?#\s]+)(?:[?#]\S*)?$/i;
const ARXIV_DOI = /^10\.48550\/arxiv\.(.+)$/i;
const NATURE_NEWS_DOI = /^10\.1038\/d41586-/i;

export type Story = { date: string; title: string; url: string };

type StoryPapers = { story: Story; ids: string[] };

export type PaperFacts = { field: string | null; published: string | null };

type TextAnswer = { body: string } | { problem: string };

function oneLine(value: unknown) {
	return String(value || "")
		.replace(/\s+/g, " ")
		.trim();
}

function plainText(html: string) {
	return oneLine(htmlToText(String(html || "")));
}

function rendered(field: unknown) {
	if (isJsonObject(field) && typeof field.rendered === "string") {
		return field.rendered;
	}
	return "";
}

function newestFirst(stories: Story[]) {
	return stories.sort((a, b) => b.date.localeCompare(a.date));
}

export function arxivIdsInHtml(html: unknown): string[] {
	const ids: string[] = [];
	for (const match of String(html || "").matchAll(ARXIV_LINK)) {
		const id = match[1];
		if (id !== undefined && isArxivId(id) && !ids.includes(id)) {
			ids.push(id);
		}
	}
	return ids;
}

function paperOfHref(href: string): string | null {
	const arxiv = arxivIdsInHtml(href)[0];
	if (arxiv !== undefined) {
		return `arxiv:${arxiv}`;
	}
	const doiLink = href.match(DOI_LINK);
	if (doiLink === null || doiLink[1] === undefined) {
		return null;
	}
	let doi: string;
	try {
		doi = decodeURIComponent(doiLink[1]).toLowerCase();
	} catch {
		return null;
	}
	const arxivDoi = doi.match(ARXIV_DOI);
	if (
		arxivDoi !== null &&
		arxivDoi[1] !== undefined &&
		isArxivId(arxivDoi[1])
	) {
		return `arxiv:${arxivDoi[1]}`;
	}
	if (NATURE_NEWS_DOI.test(doi)) {
		return null;
	}
	return `doi:${doi}`;
}

export function paperIdsInHtml(html: string): string[] {
	const ids: string[] = [];
	for (const match of html.matchAll(/\shref\s*=\s*"([^"]*)"/gi)) {
		const id = paperOfHref(decodeHTML(match[1] || "").trim());
		if (id !== null && !ids.includes(id)) {
			ids.push(id);
		}
	}
	return ids;
}

export function quantaStories(posts: unknown[], startDate: string): Story[] {
	const stories: Story[] = [];
	for (const post of posts) {
		if (
			isJsonObject(post) &&
			typeof post.date === "string" &&
			/^\d{4}-\d{2}-\d{2}/.test(post.date) &&
			post.date.slice(0, 10) >= startDate &&
			typeof post.link === "string"
		) {
			stories.push({
				date: post.date.slice(0, 10),
				title: plainText(rendered(post.title)),
				url: post.link,
			});
		}
	}
	return newestFirst(stories);
}

function itemField(item: string, tag: string) {
	const found = item.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
	if (found === null) {
		return "";
	}
	const text = (found[1] || "").replace(
		/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/,
		"$1",
	);
	return oneLine(decodeHTML(text));
}

export function natureStories(xml: string, startDate: string): Story[] {
	const stories: Story[] = [];
	for (const match of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
		const item = match[0];
		const url = itemField(item, "link");
		const date = itemField(item, "dc:date").slice(0, 10);
		if (
			/\/articles\/d\d/.test(url) &&
			/^\d{4}-\d{2}-\d{2}$/.test(date) &&
			date >= startDate
		) {
			stories.push({ date: date, title: itemField(item, "title"), url: url });
		}
	}
	return newestFirst(stories);
}

export function aiReason(field: string): string | null {
	if (AI_CATEGORIES.includes(field) || AI_JOURNAL.test(field)) {
		return field;
	}
	return null;
}

function idsAlreadyInDigests(file: string): Set<string> {
	if (!existsSync(file)) {
		return new Set();
	}
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		fail(`can't read ${file} (${errorCode(error)})`);
	}
	for (const line of readLines(text)) {
		if (line.problem !== undefined) {
			fail(`line ${line.number} of ${file} doesn't load`);
		}
	}
	const known = new Set<string>();
	const ids = idsInText(text);
	for (const id of ids.arxiv) {
		known.add(`arxiv:${id}`);
	}
	for (const id of ids.other) {
		known.add(id.toLowerCase());
	}
	return known;
}

async function getText(url: string): Promise<TextAnswer> {
	const answer = await request(url);
	if ("problem" in answer) {
		return { problem: `${answer.problem} (${url})` };
	}
	if (!answer.ok) {
		return { problem: `answered HTTP ${answer.status} (${url})` };
	}
	return { body: answer.text() };
}

function pause(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function storyPapers(
	outlet: string,
	stories: Story[],
	site: string,
): Promise<StoryPapers[]> {
	const read: StoryPapers[] = [];
	let first = true;
	for (const story of stories) {
		if (!story.url.startsWith(site)) {
			console.error(
				`surprise.ts: ${outlet} story not read, its address is not on ${site}: ${story.url}`,
			);
			continue;
		}
		if (!first) {
			// biome-ignore lint/performance/noAwaitInLoops: one page at a time, a second apart, keeps the site's load light
			await pause(PAGE_PAUSE_MS);
		}
		first = false;
		const answer = await getText(story.url);
		if ("problem" in answer) {
			console.error(`surprise.ts: ${outlet} story page ${answer.problem}`);
			continue;
		}
		read.push({ story: story, ids: paperIdsInHtml(answer.body) });
	}
	return read;
}

async function quantaCandidates(startDate: string, endDate: string | null) {
	let url = `${QUANTA_API}/posts?after=${startDate}T00:00:00&per_page=50&_fields=date,link,title`;
	if (endDate !== null) {
		url += `&before=${daysBefore(endDate, -1)}T00:00:00`;
	}
	const answer = await getText(url);
	if ("problem" in answer) {
		console.error(`surprise.ts: Quanta ${answer.problem}`);
		return null;
	}
	let posts: unknown;
	try {
		posts = JSON.parse(answer.body);
	} catch {
		posts = null;
	}
	if (!Array.isArray(posts)) {
		console.error(
			`surprise.ts: Quanta answered something that isn't a list (${url})`,
		);
		return null;
	}
	let stories = quantaStories(posts, startDate);
	if (endDate !== null) {
		stories = stories.filter((story) => story.date <= endDate);
	}
	return storyPapers("Quanta", stories, QUANTA_SITE);
}

async function natureCandidates(startDate: string, endDate: string) {
	const answer = await getText(NATURE_FEED);
	if ("problem" in answer) {
		console.error(`surprise.ts: Nature ${answer.problem}`);
		return null;
	}
	const stories = natureStories(answer.body, startDate).filter(
		(story) => story.date <= endDate,
	);
	return storyPapers("Nature", stories, NATURE_SITE);
}

async function arxivFacts(ids: string[]) {
	const facts = new Map<string, PaperFacts>();
	if (ids.length === 0) {
		return facts;
	}
	const bare = ids.map((id) => id.slice("arxiv:".length));
	const answer = await arxivRequest(
		`${ARXIV_API}?id_list=${bare.join(",")}&max_results=${bare.length}`,
	);
	if (apiFailed(answer) || !answer.ok) {
		console.error(
			`surprise.ts: arXiv ${answer.problem || `answered HTTP ${answer.status}`} (${answer.url}); ` +
				"arXiv papers' fields are unknown",
		);
		return null;
	}
	for (const paper of parseFeed(answer.body)) {
		facts.set(paper.id, {
			field: paper.category || null,
			published: paper.published || null,
		});
	}
	return facts;
}

async function doiFacts(id: string): Promise<PaperFacts | null> {
	const answer = await crossrefPaper(id.slice("doi:".length));
	if ("entry" in answer) {
		if (typeof answer.entry.source === "string") {
			return { field: answer.entry.source, published: answer.published };
		}
		console.error(`surprise.ts: Crossref names no journal for ${id}`);
		return { field: null, published: answer.published };
	}
	if ("problem" in answer) {
		console.error(`surprise.ts: Crossref ${answer.problem}: ${id}`);
	} else if (answer.missing === "not found") {
		console.error(`surprise.ts: Crossref doesn't know ${id}; passed over`);
		return null;
	} else {
		console.error(
			`surprise.ts: Crossref's record of ${id} has no title or author`,
		);
	}
	return { field: null, published: null };
}

function onOrAfter(published: string, cutoff: string) {
	return published >= cutoff.slice(0, published.length);
}

export type Verdict =
	| "in digests"
	| "passed over"
	| "field unknown"
	| "AI paper"
	| "story's paper";

export function paperVerdict(
	inDigests: boolean,
	facts: PaperFacts | null,
	cutoff: string,
): Verdict {
	if (inDigests) {
		return "in digests";
	}
	if (facts === null) {
		return "passed over";
	}
	if (facts.published !== null && !onOrAfter(facts.published, cutoff)) {
		return "passed over";
	}
	if (facts.field === null) {
		return "field unknown";
	}
	if (aiReason(facts.field) !== null) {
		return "AI paper";
	}
	return "story's paper";
}

async function sectionLines(
	channels: (StoryPapers[] | null)[],
	known: Set<string>,
): Promise<(string[] | null)[]> {
	const arxivIds: string[] = [];
	for (const stories of channels) {
		for (const read of stories || []) {
			for (const id of read.ids) {
				if (
					id.startsWith("arxiv:") &&
					!known.has(id) &&
					!arxivIds.includes(id)
				) {
					arxivIds.push(id);
				}
			}
		}
	}
	const fromArxiv = await arxivFacts(arxivIds);
	const fromCrossref = new Map<string, PaperFacts | null>();

	async function storyLine(read: StoryPapers) {
		const { story, ids } = read;
		const cutoff = daysBefore(story.date, RECENT_DAYS);
		for (const id of ids) {
			let text = `${story.date} ${id} ${story.title} ${story.url}`;
			const inDigests = known.has(id);
			let facts: PaperFacts | null = { field: null, published: null };
			if (!inDigests && id.startsWith("arxiv:") && fromArxiv !== null) {
				facts = fromArxiv.get(id) || facts;
			} else if (!inDigests && id.startsWith("doi:")) {
				if (!fromCrossref.has(id)) {
					// biome-ignore lint/performance/noAwaitInLoops: the walk stops at the story's paper, so later DOIs are never asked
					fromCrossref.set(id, await doiFacts(id));
				}
				facts = fromCrossref.get(id) || null;
			}
			const verdict = paperVerdict(inDigests, facts, cutoff);
			if (verdict === "passed over") {
				continue;
			}
			if (verdict === "in digests") {
				return `${text} (in digests)`;
			}
			if (verdict === "field unknown") {
				return `${text} (field unknown)`;
			}
			let field = "";
			if (facts !== null && facts.field !== null) {
				field = facts.field;
			}
			if (verdict === "AI paper") {
				console.error(
					`surprise.ts: left out ${id}, an AI paper (${field}), linked from ${story.url}`,
				);
				return null;
			}
			if (id.startsWith("doi:")) {
				text += ` | ${field}`;
			}
			return text;
		}
		return null;
	}

	const sections: (string[] | null)[] = [];
	for (const stories of channels) {
		if (stories === null) {
			sections.push(null);
			continue;
		}
		const lines: string[] = [];
		for (const read of stories) {
			// biome-ignore lint/performance/noAwaitInLoops: Crossref is asked one DOI at a time, in story order
			const printed = await storyLine(read);
			if (printed !== null) {
				lines.push(printed);
			}
		}
		sections.push(lines);
	}
	return sections;
}

function printSection(heading: string, lines: string[] | null) {
	if (lines === null) {
		console.log(`${heading} not available`);
	} else if (lines.length === 0) {
		console.log(`${heading} none`);
	} else {
		console.log(heading);
		for (const line of lines) {
			console.log(line);
		}
	}
}

async function main(args: string[]) {
	const parsed = takeDateOption(args);
	let file: string | undefined;
	if (parsed !== null && parsed.rest.length === 1) {
		file = parsed.rest[0];
	}
	if (parsed === null || file === undefined || file === "") {
		console.error(USAGE);
		process.exitCode = 1;
		return;
	}
	const today = jakartaToday();
	const date = parsed.date;
	if (date !== null) {
		const problem = runDateProblem(date, today);
		if (problem !== null) {
			fail(problem);
		}
	}
	const known = idsAlreadyInDigests(file);
	const lastDay = date || today;
	const firstDay = daysBefore(lastDay, DAYS - 1);

	const quanta = await quantaCandidates(firstDay, date);
	const nature = await natureCandidates(firstDay, lastDay);
	const [quantaLines, natureLines] = await sectionLines(
		[quanta, nature],
		known,
	);
	printSection(QUANTA_HEADING, quantaLines || null);
	printSection(NATURE_HEADING, natureLines || null);

	// exitCode lets output finish
	if (quanta === null && nature === null) {
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
