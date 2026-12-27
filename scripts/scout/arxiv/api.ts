// arXiv API and OAI-PMH readers
import { randomBytes } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { decodeXML } from "entities";
import { XMLParser } from "fast-xml-parser";
import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import { FIELD_CAPS } from "../../../shared/entry-checks.ts";
import { errorCode, isJsonObject } from "../../../shared/narrow.ts";
import { cutAtWord } from "../../../shared/text.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { request } from "../../lib/http.ts";
import CATEGORIES from "./categories.json" with { type: "json" };

export { isArxivId, normalizeId };

export const OAI = process.env.ARXIV_OAI || CONSTANTS.arxivOai;
// arXiv's terms: 3 s apart
export const ARXIV_PAUSE_MS = Number(
	process.env.ARXIV_PAUSE_MS || CONSTANTS.arxivPauseMs,
);
const PACING_FOLDER = "liminal-arxiv-pacing";
const PACING_RECORD = "legacy-apis";

type Link = { label: string; url: string };

// Keys follow written order
export type Paper = {
	id: string;
	type: "paper";
	title: string;
	authors: string[];
	published: string;
	source?: string;
	category?: string;
	url?: string;
	links?: Link[];
	abstract?: string;
	journal_ref?: string;
	comment?: string;
	pick?: string;
	pick_source?: string;
	venue?: string;
	venue_source?: string;
	ad_hoc?: true;
};

export type ArxivResponse = {
	url: string;
	status: number;
	ok: boolean;
	body: string;
	problem?: never;
};

type ArxivNoAnswer = {
	url: string;
	problem: string;
	status?: never;
	ok?: never;
	body?: never;
};

export type ArxivAnswer = ArxivResponse | ArxivNoAnswer;

export type Refusal = {
	time: string;
	service: "arXiv API" | "OAI-PMH";
	status: number;
	path: string;
};

export function categoryName(code: string): string {
	const names: Record<string, string> = CATEGORIES;
	return names[code] || code;
}

export function rejectedId(xml: string): string | null {
	const match = xml.match(/#incorrect_id_format_for_([^<\s]+)/);
	if (match === null || match[1] === undefined) {
		return null;
	}
	return match[1];
}

// Decode entities, collapse whitespace
export function text(xml: string) {
	return decodeXML(xml).replace(/\s+/g, " ").trim();
}

export function field(entry: string, tag: string) {
	const match = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
	if (match === null || match[1] === undefined) {
		return "";
	}
	return match[1];
}

function addCategory(paper: Paper, primary: string | undefined) {
	if (!primary) {
		paper.source = "arXiv";
		return;
	}
	paper.source = `arXiv ${categoryName(primary)}`;
	// Some names are shared
	paper.category = primary;
}

type PaperFields = {
	id: string;
	title: string;
	authors: string[];
	published: string;
	primary: string | undefined;
	abstract: string;
	journalRef: string;
	comment: string;
};

function paperEntry(fields: PaperFields): Paper {
	const paper: Paper = {
		id: `arxiv:${fields.id}`,
		type: "paper",
		title: fields.title,
		authors: fields.authors,
		published: fields.published,
	};
	addCategory(paper, fields.primary);
	paper.url = `https://arxiv.org/abs/${fields.id}`;
	paper.links = [{ label: "PDF", url: `https://arxiv.org/pdf/${fields.id}` }];
	paper.abstract = fields.abstract;
	if (fields.journalRef) {
		paper.journal_ref = cutAtWord(fields.journalRef, FIELD_CAPS.journalRef);
	}
	if (fields.comment) {
		paper.comment = cutAtWord(fields.comment, FIELD_CAPS.comment);
	}
	return paper;
}

// text() decodes entities later
const PARSER = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "@",
	parseTagValue: false,
	trimValues: false,
	processEntities: false,
});

function readXml(xml: string): unknown {
	try {
		return PARSER.parse(xml);
	} catch {
		return undefined;
	}
}

function xmlAt(node: unknown, ...path: string[]): unknown {
	let found = node;
	for (const name of path) {
		if (!isJsonObject(found)) {
			return undefined;
		}
		found = found[name];
		if (Array.isArray(found)) {
			found = found[0];
		}
	}
	return found;
}

function xmlList(node: unknown, name: string): unknown[] {
	if (!isJsonObject(node)) {
		return [];
	}
	const found = node[name];
	if (Array.isArray(found)) {
		return found;
	}
	if (found === undefined) {
		return [];
	}
	return [found];
}

function xmlText(node: unknown): string {
	if (typeof node === "string") {
		return node;
	}
	if (isJsonObject(node) && typeof node["#text"] === "string") {
		return node["#text"];
	}
	return "";
}

function xmlAttribute(node: unknown, name: string): string | undefined {
	if (isJsonObject(node) && typeof node[`@${name}`] === "string") {
		return node[`@${name}`] as string;
	}
	return undefined;
}

export function parseFeed(xml: string): Paper[] {
	return xmlList(xmlAt(readXml(xml), "feed"), "entry").map((entry) => {
		const id = normalizeId(
			xmlText(xmlAt(entry, "id")).replace(/^https?:\/\/arxiv\.org\/abs\//, ""),
		);
		const primary = xmlAttribute(
			xmlAt(entry, "arxiv:primary_category"),
			"term",
		);
		return paperEntry({
			id: id,
			title: text(xmlText(xmlAt(entry, "title"))),
			authors: xmlList(entry, "author")
				.filter((author) => xmlAt(author, "name") !== undefined)
				.map((author) => text(xmlText(xmlAt(author, "name")))),
			published: xmlText(xmlAt(entry, "published")).slice(0, 10), // first version
			primary: primary || undefined,
			abstract: text(xmlText(xmlAt(entry, "summary"))),
			journalRef: text(xmlText(xmlAt(entry, "arxiv:journal_ref"))),
			comment: text(xmlText(xmlAt(entry, "arxiv:comment"))),
		});
	});
}

export function parseOaiRecord(
	arxivXml: string,
	rawXml: string,
	id: string,
): Paper {
	id = normalizeId(id);
	const record = xmlAt(
		readXml(arxivXml),
		"OAI-PMH",
		"GetRecord",
		"record",
		"metadata",
		"arXiv",
	);
	const authors = xmlList(xmlAt(record, "authors"), "author").map((author) => {
		const parts = [
			xmlText(xmlAt(author, "forenames")),
			xmlText(xmlAt(author, "keyname")),
			xmlText(xmlAt(author, "suffix")),
		];
		return parts
			.map((part) => text(part))
			.filter((part) => part !== "")
			.join(" ");
	});
	const primary = text(xmlText(xmlAt(record, "categories"))).split(" ")[0];
	// Convert HTTP date to ISO
	const versions = xmlList(
		xmlAt(
			readXml(rawXml),
			"OAI-PMH",
			"GetRecord",
			"record",
			"metadata",
			"arXivRaw",
		),
		"version",
	);
	const firstVersion = versions.find(
		(version) => xmlAttribute(version, "version") === "v1",
	);
	let published = "";
	const date = new Date(xmlText(xmlAt(firstVersion, "date")));
	if (!Number.isNaN(date.getTime())) {
		published = date.toISOString().slice(0, 10);
	}

	return paperEntry({
		id: id,
		title: text(xmlText(xmlAt(record, "title"))),
		authors: authors,
		published: published,
		primary: primary,
		abstract: text(xmlText(xmlAt(record, "abstract"))),
		journalRef: text(xmlText(xmlAt(record, "journal-ref"))),
		comment: text(xmlText(xmlAt(record, "comments"))),
	});
}

export function oaiError(xml: string) {
	const error = xmlAt(readXml(xml), "OAI-PMH", "error");
	const code = xmlAttribute(error, "code");
	if (code === undefined || code === "") {
		return null;
	}
	return { code: code, reason: text(xmlText(error)) };
}

let lastRequestEnded = 0;

export function refusalRecord(): string {
	return join(tmpdir(), PACING_FOLDER, "refusals");
}

// Refuse links planted at record
export function recordRefusal(file: string, refusal: Refusal): void {
	// Owner-only folder
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const flags =
		constants.O_WRONLY |
		constants.O_APPEND |
		constants.O_CREAT |
		constants.O_NOFOLLOW;
	const descriptor = openSync(file, flags, 0o600);
	try {
		writeSync(descriptor, `${JSON.stringify(refusal)}\n`);
	} finally {
		closeSync(descriptor);
	}
}

export function readRefusals(file: string): Refusal[] {
	if (!existsSync(file) && !isLink(file)) {
		return [];
	}
	if (!lstatSync(file).isFile()) {
		throw new Error(`${file} is not a regular file`);
	}
	const refusals: Refusal[] = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		let value: unknown = null;
		try {
			value = JSON.parse(line);
		} catch {
			continue;
		}
		if (isRefusal(value)) {
			refusals.push(value);
		}
	}
	return refusals;
}

function isLink(file: string) {
	try {
		return lstatSync(file).isSymbolicLink();
	} catch {
		return false;
	}
}

function isRefusal(value: unknown): value is Refusal {
	return (
		isJsonObject(value) &&
		typeof value.time === "string" &&
		!Number.isNaN(Date.parse(value.time)) &&
		(value.service === "arXiv API" || value.service === "OAI-PMH") &&
		typeof value.status === "number" &&
		typeof value.path === "string"
	);
}

function keepRefusal(url: string, status: number) {
	let service: Refusal["service"] = "arXiv API";
	if (url.startsWith(OAI)) {
		service = "OAI-PMH";
	}
	const file = refusalRecord();
	try {
		recordRefusal(file, {
			time: new Date().toISOString(),
			service: service,
			status: status,
			path: new URL(url).pathname,
		});
	} catch (error) {
		console.error(
			`arxiv.ts: can't keep the refusal in ${file} (${errorCode(error)})`,
		);
	}
}

function pacingRecord() {
	return join(tmpdir(), PACING_FOLDER, PACING_RECORD);
}

function recordedEnd(record: string) {
	let recorded: number;
	try {
		// Regular files only, never links
		if (!lstatSync(record).isFile()) {
			return 0;
		}
		recorded = Number(readFileSync(record, "utf8").trim());
	} catch {
		return 0;
	}
	if (!Number.isFinite(recorded)) {
		return 0;
	}
	return recorded;
}

// Write temp file, then rename
function writeRecord(record: string, endTime: number) {
	const folder = dirname(record);
	// Owner-only folder
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const temporary = join(
		folder,
		`${basename(record)}.${randomBytes(8).toString("hex")}`,
	);
	// wx refuses an existing name
	writeFileSync(temporary, String(endTime), { flag: "wx" });
	try {
		renameSync(temporary, record);
	} catch (error) {
		unlinkSync(temporary);
		throw error;
	}
}

export async function arxivRequest(url: string): Promise<ArxivAnswer> {
	const record = pacingRecord();
	const previousEnd = Math.max(lastRequestEnded, recordedEnd(record));
	let waitMs = previousEnd + ARXIV_PAUSE_MS - Date.now();
	// Ignore implausibly long waits
	if (waitMs > ARXIV_PAUSE_MS) {
		waitMs = ARXIV_PAUSE_MS;
	}
	if (waitMs > 0) {
		await pause(waitMs);
	}
	try {
		const answer = await request(url);
		if ("problem" in answer) {
			return { url: url, problem: answer.problem };
		}
		if (answer.status === 429 || answer.status === 503) {
			keepRefusal(url, answer.status);
		}
		return {
			url: url,
			status: answer.status,
			ok: answer.ok,
			body: answer.text(),
		};
	} finally {
		lastRequestEnded = Date.now();
		try {
			writeRecord(record, lastRequestEnded);
		} catch {
			// Pacing only lost across runs
		}
	}
}

export function whatHappened(answer: ArxivAnswer, expected: string): string {
	if (answer.problem !== undefined) {
		return answer.problem;
	}
	if (answer.ok) {
		return `answered with something that isn't ${expected} (starts "${text(answer.body).slice(0, 40)}")`;
	}
	const said = answer.body.trim();
	if (said !== "" && said.length <= 100 && !said.includes("<")) {
		return `answered HTTP ${answer.status} "${said}"`;
	}
	return `answered HTTP ${answer.status}`;
}

export function apiFailed(answer: ArxivAnswer): boolean {
	if (answer.problem !== undefined) {
		return true;
	}
	if (answer.status === 429 || answer.status >= 500) {
		return true;
	}
	return answer.ok && !answer.body.includes("<feed");
}
