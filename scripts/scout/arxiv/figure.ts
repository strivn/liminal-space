// Record each paper's Figure 1
import { existsSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { decodeHTML, decodeHTMLAttribute } from "entities";
import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import { FIELD_CAPS } from "../../../shared/entry-checks.ts";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import { cutAtWord } from "../../../shared/text.ts";
import {
	type ParsedLine,
	readDigests,
	writeChangedLines,
} from "../../digests/digests-file.ts";
import { type Fail, failer } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { attribute, type Tag, tagsNamed } from "../../lib/html.ts";
import { request } from "../../lib/http.ts";
import { readStoredPage, storePage } from "./html-store.ts";

const fail: Fail = failer("figure.ts");

const USAGE =
	"usage: node scripts/scout/arxiv/figure.ts <digests file> <id> [<id> ...]";
const HTML_BASE = (process.env.ARXIV_HTML_BASE || CONSTANTS.arxivHtml).replace(
	/\/+$/,
	"",
);
const DEFAULT_DELAY_MS = CONSTANTS.crawlDelayMs;
const MAX_PAPERS = 10;

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg"];

const FIGURE_ONE = /^(Figure|Fig\.)\s?1(?!\d|\.\d)/;

type FigureElement = {
	start: number;
	end: number;
	innerStart: number;
	innerEnd: number;
	children: FigureElement[];
};

type OpenFigure = {
	start: number;
	innerStart: number;
	children: FigureElement[];
};

type FoundFigure =
	| { imageUrl: string; caption: string; width?: number; height?: number }
	| { reason: string };

type Figure = {
	src: string;
	caption: string;
	from: string;
	width?: number;
	height?: number;
};

type ArxivAnswer =
	| {
			url: string;
			finalUrl: string;
			status: number;
			ok: boolean;
			bytes: Buffer;
	  }
	| { url: string; problem: string };

function textOf(html: string) {
	let text = "";
	let from = 0;
	for (const tag of tagsNamed(html, null)) {
		text += html.slice(from, tag.start);
		from = tag.end;
	}
	return decodeHTML(text + html.slice(from));
}

function withoutBlocks(html: string, open: RegExp, close: RegExp) {
	let kept = "";
	let from = 0;
	open.lastIndex = 0;
	let start = open.exec(html);
	while (start !== null) {
		close.lastIndex = open.lastIndex;
		const end = close.exec(html);
		if (end === null) {
			break;
		}
		kept += html.slice(from, start.index);
		from = close.lastIndex;
		open.lastIndex = from;
		start = open.exec(html);
	}
	return kept + html.slice(from);
}

function firstCaption(html: string) {
	const tags = tagsNamed(html, ["figcaption"]);
	const opening = tags.find((tag) => !tag.closing);
	if (opening === undefined) {
		return null;
	}
	const closing = tags.find((tag) => tag.closing && tag.start >= opening.end);
	if (closing === undefined) {
		return null;
	}
	return html.slice(opening.end, closing.start);
}

function captionText(html: string) {
	let text = "";
	let from = 0;
	let opening: Tag | null = null;
	for (const tag of tagsNamed(html, ["math"])) {
		if (tag.start < from) {
			continue;
		}
		if (!tag.closing) {
			if (opening === null) {
				opening = tag;
			}
			continue;
		}
		if (opening === null) {
			continue;
		}
		text += wordsOf(html.slice(from, opening.start));
		const tex = attribute(opening.text, "alttext");
		if (tex === null) {
			text += wordsOf(html.slice(opening.start, tag.end));
		} else {
			text += `$${decodeHTMLAttribute(tex)}$`;
		}
		from = tag.end;
		opening = null;
	}
	text += wordsOf(html.slice(from));
	return text.replace(/\s+/g, " ").trim();
}

function wordsOf(html: string) {
	return textOf(html).replaceAll("$", "\\$");
}

function figureElements(html: string) {
	const figures: FigureElement[] = [];
	const open: OpenFigure[] = [];
	for (const tag of tagsNamed(html, ["figure"])) {
		if (!tag.closing) {
			open.push({
				start: tag.start,
				innerStart: tag.end,
				children: [],
			});
		} else {
			const opened = open.pop();
			if (opened === undefined) {
				continue;
			}
			const figure: FigureElement = {
				start: opened.start,
				end: tag.end,
				innerStart: opened.innerStart,
				innerEnd: tag.start,
				children: opened.children,
			};
			const parent = open[open.length - 1];
			if (parent !== undefined) {
				parent.children.push(figure);
			}
			figures.push(figure);
		}
	}
	// Sort back into opening order
	figures.sort((a, b) => a.start - b.start);
	return figures;
}

function ownContent(html: string, figure: FigureElement) {
	let content = "";
	let from = figure.innerStart;
	for (const child of figure.children) {
		content += html.slice(from, child.start);
		from = child.end;
	}
	content += html.slice(from, figure.innerEnd);
	return content;
}

function firstGraphic(html: string) {
	for (const found of tagsNamed(html, ["img", "object"])) {
		if (found.closing) {
			continue;
		}
		const tag = found.text;
		if (found.name === "img") {
			const src = decodeHTMLAttribute(attribute(tag, "src") || "").trim();
			const classes = (attribute(tag, "class") || "").split(/\s+/);
			if (src !== "" && !classes.includes("ltx_missing_image")) {
				return { address: src, tag: tag };
			}
		} else {
			const type = decodeHTMLAttribute(attribute(tag, "type") || "")
				.trim()
				.toLowerCase();
			const data = decodeHTMLAttribute(attribute(tag, "data") || "").trim();
			if (type === "image/svg+xml" && data !== "") {
				return { address: data, tag: tag };
			}
		}
	}
	return null;
}

function sizeAttribute(tag: string, name: string) {
	const value = attribute(tag, name);
	if (value === null || !/^\d+(\.\d+)?$/.test(value.trim())) {
		return null;
	}
	const pixels = Math.round(Number(value.trim()));
	if (pixels <= 0) {
		return null;
	}
	return pixels;
}

function extensionOf(url: URL) {
	const fileName = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
	const dot = fileName.lastIndexOf(".");
	if (dot === -1) {
		return "";
	}
	return fileName.slice(dot + 1).toLowerCase();
}

export function figureFromHtml(html: string, baseUrl: string): FoundFigure {
	// Skip comments, scripts and styles
	const withoutComments = withoutBlocks(html, /<!--/g, /--!?>/g);
	const withoutScripts = withoutBlocks(
		withoutComments,
		/<script\b/gi,
		/<\/script>/gi,
	);
	const page = withoutBlocks(withoutScripts, /<style\b/gi, /<\/style>/gi);
	for (const figure of figureElements(page)) {
		const caption = firstCaption(ownContent(page, figure));
		if (caption === null) {
			continue;
		}
		const text = captionText(caption);
		if (!FIGURE_ONE.test(text)) {
			continue;
		}
		const graphic = firstGraphic(
			page.slice(figure.innerStart, figure.innerEnd),
		);
		if (graphic === null) {
			return { reason: "its Figure 1 holds no image file" };
		}
		let imageUrl: URL;
		try {
			imageUrl = new URL(graphic.address, baseUrl);
		} catch {
			return { reason: "its Figure 1 holds no image file" };
		}
		if (
			!imageUrl.href.startsWith(FIGURE_SITE) &&
			!imageUrl.href.startsWith(`${HTML_BASE}/`)
		) {
			return { reason: "its image is not under arXiv's HTML pages" };
		}
		// Skip EPS and PDF files
		if (!IMAGE_EXTENSIONS.includes(extensionOf(imageUrl))) {
			return { reason: "its image isn't PNG, JPEG, GIF, WebP or SVG" };
		}
		const found: FoundFigure = { imageUrl: imageUrl.href, caption: text };
		// Both sizes or neither
		const width = sizeAttribute(graphic.tag, "width");
		const height = sizeAttribute(graphic.tag, "height");
		if (width !== null && height !== null) {
			found.width = width;
			found.height = height;
		}
		return found;
	}
	return { reason: "it has no Figure 1" };
}

function report(id: string, message: string) {
	console.error(`figure.ts: ${id}: ${message}`);
}

function paperEntries(digests: ParsedLine[], id: string) {
	const matches: { index: number; entry: JsonObject }[] = [];
	for (const item of digests) {
		if (!isJsonObject(item.digest) || !Array.isArray(item.digest.entries)) {
			continue;
		}
		const entries: unknown[] = item.digest.entries;
		for (const entry of entries) {
			if (
				isJsonObject(entry) &&
				entry.type === "paper" &&
				entry.id === `arxiv:${id}`
			) {
				matches.push({ index: item.index, entry: entry });
			}
		}
	}
	return matches;
}

const FIGURE_SITE = "https://arxiv.org/html/";

function hasFigure(entry: JsonObject) {
	const figure = entry.figure;
	if (figure === null || typeof figure !== "object" || Array.isArray(figure)) {
		return false;
	}
	return (
		"src" in figure &&
		typeof figure.src === "string" &&
		figure.src.startsWith(FIGURE_SITE)
	);
}

let lastRequestEnded = 0;

async function arxivGet(url: string, delayMs: number): Promise<ArxivAnswer> {
	const waitMs = lastRequestEnded + delayMs - Date.now();
	if (waitMs > 0) {
		await pause(waitMs);
	}
	try {
		const answer = await request(url);
		if ("problem" in answer) {
			return { url: url, problem: answer.problem };
		}
		return {
			url: url,
			finalUrl: answer.finalUrl,
			status: answer.status,
			ok: answer.ok,
			bytes: answer.bytes,
		};
	} finally {
		lastRequestEnded = Date.now();
	}
}

function whatHappened(answer: ArxivAnswer) {
	if ("problem" in answer) {
		return `${answer.problem} (${answer.url})`;
	}
	return `answered HTTP ${answer.status} (${answer.url})`;
}

async function fetchPage(id: string, delayMs: number): Promise<ArxivAnswer> {
	const url = `${HTML_BASE}/${id}`;
	const stored = readStoredPage(id);
	if (stored !== null) {
		return {
			url: url,
			finalUrl: stored.finalUrl,
			status: stored.status,
			ok: stored.status >= 200 && stored.status < 300,
			bytes: Buffer.from(stored.text, "utf8"),
		};
	}
	const page = await arxivGet(url, delayMs);
	if ("status" in page && (page.status === 200 || page.status === 404)) {
		storePage(id, {
			status: page.status,
			finalUrl: page.finalUrl,
			text: page.bytes.toString("utf8"),
			storedAt: new Date().toISOString(),
		});
	}
	return page;
}

async function fetchFigure(
	id: string,
	delayMs: number,
): Promise<{ reason: string } | { failure: string } | { figure: Figure }> {
	const page = await fetchPage(id, delayMs);
	if ("status" in page && page.status === 404) {
		return { reason: `arXiv has no HTML version of ${id}` };
	}
	if ("problem" in page || !page.ok) {
		return { failure: whatHappened(page) };
	}
	const found = figureFromHtml(page.bytes.toString("utf8"), page.finalUrl);
	if ("reason" in found) {
		return { reason: found.reason };
	}
	// Key order matches page reading
	const figure: Figure = {
		src: found.imageUrl,
		caption: cutAtWord(found.caption, FIELD_CAPS.caption),
		from: page.finalUrl,
	};
	if (found.width !== undefined && found.height !== undefined) {
		figure.width = found.width;
		figure.height = found.height;
	}
	return { figure: figure };
}

function delayFromEnvironment() {
	const value = process.env.FIGURE_DELAY_MS;
	if (value === undefined || value.trim() === "") {
		return DEFAULT_DELAY_MS;
	}
	const delayMs = Number(value);
	if (Number.isNaN(delayMs) || delayMs < 0) {
		fail(
			`FIGURE_DELAY_MS must be a number of milliseconds, 0 or more, not "${value}"`,
		);
	}
	return delayMs;
}

async function main(args: string[]) {
	const file = args[0];
	if (!file || args.length < 2) {
		console.error(USAGE);
		process.exit(1);
	}
	const delayMs = delayFromEnvironment();
	if (!existsSync(file)) {
		fail(`${file} doesn't exist`);
	}

	const ids: string[] = [];
	for (const raw of args.slice(1)) {
		const id = normalizeId(raw);
		if (!ids.includes(id)) {
			ids.push(id);
		}
	}
	const decided = papersToFetch(file, ids);
	const thisRun = decided.wanted.slice(0, MAX_PAPERS);
	const nextRun = decided.wanted.slice(MAX_PAPERS);
	const fetched = await fetchFigures(thisRun, delayMs);
	const added = addFigures(file, fetched.figures);
	let noun = "figures";
	if (added === 1) {
		noun = "figure";
	}
	console.log(`added ${added} ${noun} to ${file}`);
	if (nextRun.length > 0) {
		console.log(
			`not done in this run (at most ${MAX_PAPERS} a run): ${nextRun.join(", ")}; run the same command again for them`,
		);
	}

	// exit() could cut off output
	if (decided.failed || fetched.failed) {
		process.exitCode = 1;
	}
}

function papersToFetch(file: string, ids: string[]) {
	let failed = false;
	const wanted: string[] = [];
	const before = readDigests(file, (line) =>
		fail(`line ${line} of ${file} doesn't load`),
	);
	for (const id of ids) {
		if (!isArxivId(id)) {
			report(id || '""', "not an arXiv id");
			failed = true;
			continue;
		}
		const papers = paperEntries(before.digests, id);
		if (papers.length === 0) {
			report(id, `no paper entry for ${id}`);
			failed = true;
		} else if (papers.every((paper) => hasFigure(paper.entry))) {
			report(id, "already has a figure");
		} else {
			wanted.push(id);
		}
	}
	return { wanted: wanted, failed: failed };
}

async function fetchFigures(ids: string[], delayMs: number) {
	let failed = false;
	const figures = new Map<string, Figure>();
	for (const id of ids) {
		// biome-ignore lint/performance/noAwaitInLoops: arXiv's crawl delay: arxivGet spaces the requests 15 s apart
		const result = await fetchFigure(id, delayMs);
		if ("failure" in result) {
			report(id, result.failure);
			failed = true;
			continue;
		}
		if ("reason" in result) {
			report(id, result.reason);
			continue;
		}
		figures.set(id, result.figure);
	}
	return { figures: figures, failed: failed };
}

function addFigures(file: string, figures: Map<string, Figure>) {
	// Reread: others may have appended
	const current = readDigests(file, (line) =>
		fail(`line ${line} of ${file} doesn't load`),
	);
	const changedLines = new Set<number>();
	let added = 0;
	for (const id of figures.keys()) {
		for (const paper of paperEntries(current.digests, id)) {
			if (!hasFigure(paper.entry)) {
				paper.entry.figure = figures.get(id);
				changedLines.add(paper.index);
				added += 1;
			}
		}
	}

	// Other lines keep exact bytes
	if (changedLines.size > 0) {
		writeChangedLines(file, current, changedLines, (real, code) =>
			fail(`couldn't write ${real}: ${code}`),
		);
	}
	return added;
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
