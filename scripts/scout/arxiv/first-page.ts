// Read each paper's author affiliations
import { setTimeout as pause } from "node:timers/promises";
import { decodeHTML } from "entities";
import type { PDFDocumentLoadingTask } from "pdfjs-dist";
import {
	getDocument,
	PDFDataRangeTransport,
} from "pdfjs-dist/legacy/build/pdf.mjs";
// Not exported from package root
import type { DocumentInitParameters } from "pdfjs-dist/types/src/display/api.js";
import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import { errorCode } from "../../../shared/narrow.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { contentsOf, stripTags, tagCursor, tagsNamed } from "../../lib/html.ts";
import { request } from "../../lib/http.ts";
import { readStoredPage, storePage } from "./html-store.ts";

const USAGE =
	"usage: node scripts/scout/arxiv/first-page.ts <arxiv-id> [<arxiv-id> ...]";
const HTML_BASE = (process.env.ARXIV_HTML_BASE || CONSTANTS.arxivHtml).replace(
	/\/+$/,
	"",
);
const PDF_BASE = (process.env.ARXIV_PDF_BASE || CONSTANTS.arxivPdf).replace(
	/\/+$/,
	"",
);
const HTML_DELAY_MS = Number(
	process.env.FIRST_PAGE_HTML_DELAY_MS || CONSTANTS.crawlDelayMs,
);
const BURST_SIZE = CONSTANTS.burstSize;
const BURST_DELAY_MS = Number(
	process.env.FIRST_PAGE_BURST_DELAY_MS || CONSTANTS.burstDelayMs,
);
const CHUNK_BYTES = 65536;

const AUTHORS = '<div class="ltx_authors">';
const AUTHORS_END = /^(?:<div[^>]*class="ltx_(?:dates|abstract)|<section)/;
const TITLE = '<h1 class="ltx_title ltx_title_document">';
const LABEL = '<span class="ltx_contact_name">';
const AFFILIATION = /class="[^"]*\bltx_role_affiliation\b[^"]*"/;

let lastHtmlEnd = 0;
let burstCount = 0;
let burstEnd = 0;

function textOf(html: string) {
	return decodeHTML(stripTags(html, " "))
		.replace(/[ \t\r\n]+/g, " ")
		.trim();
}

function withoutLabels(html: string) {
	const next = tagCursor(tagsNamed(html, ["span"]));
	let kept = "";
	let from = 0;
	for (;;) {
		const open = next((tag) => tag.text === LABEL);
		const close = next((tag) => tag.text === "</span>");
		if (open === undefined || close === undefined) {
			return kept + html.slice(from);
		}
		kept += `${html.slice(from, open.start)} `;
		from = close.end;
	}
}

function affiliationsIn(html: string) {
	const next = tagCursor(tagsNamed(html, ["span"]));
	const found: string[] = [];
	for (;;) {
		const open = next((tag) => !tag.closing && AFFILIATION.test(tag.text));
		const close = next((tag) => tag.text === "</span>");
		if (open === undefined || close === undefined) {
			return found;
		}
		const inner = html.slice(open.end, close.start);
		const text = textOf(inner).replace(/^Affiliation:\s*/i, "");
		if (text !== "") {
			found.push(text);
		}
	}
}

// Up to the dates or abstract
function authorsBlock(html: string) {
	const next = tagCursor(tagsNamed(html, ["div", "section"]));
	const open = next((tag) => tag.text === AUTHORS);
	const close = next(
		(tag, after) =>
			tag.text === "</div>" &&
			after !== undefined &&
			AUTHORS_END.test(after.text) &&
			html.slice(tag.end, after.start).trim() === "",
	);
	if (open === undefined || close === undefined) {
		return undefined;
	}
	return html.slice(open.end, close.start);
}

async function get(url: string, headers: Record<string, string> = {}) {
	const answer = await request(url, { headers: headers });
	if (!("problem" in answer)) {
		return answer;
	}
	const error = answer.error;
	if (error instanceof Error && error.name === "TimeoutError") {
		throw new Error(
			`could not fetch ${url}: no answer within ${CONSTANTS.requestTimeoutMs / 1000} seconds`,
		);
	}
	// Reason hides in error.cause
	let reason: string | undefined;
	if (error instanceof Error) {
		reason = error.message;
		const code = errorCode(error.cause);
		if (code) {
			reason = code;
		}
	}
	throw new Error(`could not fetch ${url}: ${reason}`);
}

async function fromHtml(id: string) {
	let html: string;
	const stored = readStoredPage(id);
	if (stored !== null) {
		if (stored.status !== 200) {
			return null;
		}
		html = stored.text;
	} else {
		const wait = lastHtmlEnd + HTML_DELAY_MS - Date.now();
		if (lastHtmlEnd > 0 && wait > 0) {
			await pause(wait);
		}
		try {
			const response = await get(`${HTML_BASE}/${id}`);
			html = response.text();
			if (response.status === 200 || response.status === 404) {
				storePage(id, {
					status: response.status,
					finalUrl: response.finalUrl,
					text: html,
					storedAt: new Date().toISOString(),
				});
			}
			if (!response.ok) {
				return null;
			}
		} catch {
			return null;
		} finally {
			lastHtmlEnd = Date.now();
		}
	}
	return headingLines(html);
}

// Title, authors and affiliations
export function headingLines(page: string) {
	const html = withoutLabels(page);
	const affiliations = affiliationsIn(html);
	if (affiliations.length === 0) {
		return null;
	}
	const lines: string[] = [];
	const title = contentsOf(html, "h1", (open) => open === TITLE)[0];
	if (title !== undefined) {
		lines.push(textOf(title));
	}
	const authors = authorsBlock(html);
	if (authors !== undefined) {
		lines.push(textOf(authors));
	} else {
		lines.push(affiliations.join("; "));
	}
	return lines.join("\n");
}

async function rangeRequest(url: string, begin: number, end: number) {
	if (Date.now() - burstEnd >= BURST_DELAY_MS) {
		burstCount = 0;
	}
	if (burstCount >= BURST_SIZE) {
		await pause(burstEnd + BURST_DELAY_MS - Date.now());
		burstCount = 0;
	}
	burstCount += 1;
	try {
		const response = await get(url, { range: `bytes=${begin}-${end - 1}` });
		if (response.status !== 206 && response.status !== 200) {
			throw new Error(`could not fetch ${url}: HTTP ${response.status}`);
		}
		const bytes = new Uint8Array(response.bytes);
		// Size follows the slash
		let total = bytes.length;
		const range = response.headers.get("content-range");
		if (response.status === 206 && range) {
			total = Number(range.split("/")[1]);
		}
		return { status: response.status, total: total, bytes: bytes };
	} finally {
		burstEnd = Date.now();
	}
}

async function fromPdf(id: string) {
	const url = `${PDF_BASE}/${id}`;
	const first = await rangeRequest(url, 0, CHUNK_BYTES);
	let rangeFailed: (reason: unknown) => void;
	const failure = new Promise<never>((_resolve, reject) => {
		rangeFailed = reject;
	});
	let source: DocumentInitParameters;
	if (first.status === 200 || first.total <= first.bytes.length) {
		// Whole file came back
		source = { data: first.bytes };
	} else {
		const transport = new PDFDataRangeTransport(first.total, first.bytes);
		// Serialise pdf.js range requests
		let queue = Promise.resolve();
		transport.requestDataRange = (begin, end) => {
			queue = queue
				.then(async () => {
					const part = await rangeRequest(url, begin, end);
					transport.onDataRange(begin, part.bytes);
				})
				.catch(rangeFailed);
		};
		source = {
			range: transport,
			disableAutoFetch: true,
			disableStream: true,
			rangeChunkSize: CHUNK_BYTES,
		};
	}
	const task = getDocument(Object.assign(source, { verbosity: 0 }));
	try {
		return await Promise.race([pageOneText(task), failure]);
	} finally {
		await task.destroy();
	}
}

async function pageOneText(task: PDFDocumentLoadingTask) {
	const doc = await task.promise;
	const page = await doc.getPage(1);
	const content = await page.getTextContent();
	let text = "";
	for (const item of content.items) {
		if (!("str" in item)) {
			continue;
		}
		text += item.str;
		if (item.hasEOL) {
			text += "\n";
		} else {
			text += " ";
		}
	}
	return text.trim();
}

async function main(args: string[]) {
	if (args.length === 0) {
		console.error(`first-page.ts: needs at least one arXiv id\n${USAGE}`);
		process.exit(1);
	}
	let failed = false;
	for (const arg of args) {
		const id = normalizeId(arg);
		if (!isArxivId(id)) {
			console.error(`first-page.ts: "${arg}" is not an arXiv id`);
			failed = true;
			continue;
		}
		// biome-ignore lint/performance/noAwaitInLoops: arXiv's crawl delay: one paper at a time, 15 s apart
		const html = await fromHtml(id);
		if (html !== null) {
			console.log(`== arxiv:${id} (from HTML) ==\n${html}\n`);
			continue;
		}
		try {
			console.log(`== arxiv:${id} (from PDF) ==\n${await fromPdf(id)}\n`);
		} catch (error) {
			let message: string | undefined;
			if (error instanceof Error) {
				message = error.message;
			}
			console.error(`first-page.ts: arxiv:${id}: ${message}`);
			failed = true;
		}
	}
	if (failed) {
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
