import { isLabFigure } from "./lab-figures.ts";
import { isJsonObject, type JsonObject } from "./narrow.ts";
import { openalexProblems } from "./openalex.ts";

const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const USABLE_DESCRIPTION_WORDS = 8;
export const ADDED_TYPES: readonly unknown[] = ["news", "article", "report"];
export const SCHEMA_KEYS = [
	"id",
	"type",
	"title",
	"authors",
	"published",
	"source",
	"url",
	"links",
	"description",
	"figure",
	"ad_hoc",
];
const TRACKING_PARAMETERS = ["fbclid", "gclid", "msclkid", "mc_cid", "mc_eid"];

export const FIELD_CAPS = {
	id: 2100,
	title: 500,
	source: 200,
	authorName: 200,
	abstract: 10_000,
	description: 20_000,
	linkLabel: 300,
	url: 2048,
	caption: 5000,
	comment: 2000,
	venue: 500,
	journalRef: 1000,
};
export const MAX_AUTHORS = 1000;
export const MAX_LINKS = 50;
const CAPPED_FIELDS = [
	["id", FIELD_CAPS.id],
	["title", FIELD_CAPS.title],
	["source", FIELD_CAPS.source],
	["abstract", FIELD_CAPS.abstract],
	["description", FIELD_CAPS.description],
	["url", FIELD_CAPS.url],
	["venue_source", FIELD_CAPS.url],
	["pick_source", FIELD_CAPS.url],
	["comment", FIELD_CAPS.comment],
	["venue", FIELD_CAPS.venue],
	["journal_ref", FIELD_CAPS.journalRef],
] as const;

type CheckMode = "add" | "check";
export function jsonErrorPosition(error: unknown) {
	if (!(error instanceof Error)) {
		return null;
	}
	const match = error.message.match(
		/at position (\d+) \(line (\d+) column (\d+)\)$/,
	);
	if (match === null) {
		return null;
	}
	return {
		offset: Number(match[1]),
		line: Number(match[2]),
		column: Number(match[3]),
	};
}

function parseLine(line: string): unknown {
	const match = line.match(/^digest\(([\s\S]*)\);?\s*$/);
	if (match === null || match[1] === undefined) {
		throw new Error("doesn't load");
	}
	try {
		return JSON.parse(match[1]);
	} catch (error) {
		const position = jsonErrorPosition(error);
		if (position === null) {
			throw new Error("doesn't load");
		}
		// Skip the "digest(" prefix
		throw new Error(`doesn't load (at column ${position.offset + 8})`);
	}
}

export class UnloadedLine extends Error {
	line: number;
	problem: string;
	constructor(line: number, problem: string) {
		super(`line ${line} ${problem}`);
		this.line = line;
		this.problem = problem;
	}
}

export type DigestLine =
	| { number: number; digest: unknown; problem?: never }
	| { number: number; problem: string; digest?: never };

export function readLines(text: string) {
	const lines = text.split("\n");
	const result: DigestLine[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line === undefined || line.trim() === "") {
			continue;
		}
		try {
			result.push({ number: i + 1, digest: parseLine(line) });
		} catch (error) {
			if (!(error instanceof Error)) {
				throw error;
			}
			result.push({ number: i + 1, problem: error.message });
		}
	}
	return result;
}
export function hasText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

const WORD_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "word" });

export function isUsableDescription(text: string): boolean {
	const withoutUrls = text.replace(/https?:\/\/\S+/g, " ");
	let words = 0;
	for (const part of WORD_SEGMENTER.segment(withoutUrls)) {
		if (part.isWordLike) {
			words += 1;
			if (words >= USABLE_DESCRIPTION_WORDS) {
				return true;
			}
		}
	}
	return false;
}

function isAbsent(value: unknown) {
	if (value === undefined || value === null) {
		return true;
	}
	return typeof value === "string" && value.trim() === "";
}

function isRealDate(text: string) {
	const date = new Date(`${text}T00:00:00Z`);
	if (Number.isNaN(date.getTime())) {
		return false;
	}
	return date.toISOString().slice(0, 10) === text;
}

export function isDay(value: unknown): value is string {
	return (
		typeof value === "string" && DATE_FORMAT.test(value) && isRealDate(value)
	);
}

export function hasControlCharacter(value: string) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point of this check
	return /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value);
}

export function withoutControlCharacters(text: string): string {
	return (
		text
			.replace(ESCAPE_SEQUENCE, "")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
			.replace(/[\x00-\x1f\x7f-\x9f]/g, "")
	);
}

const ESCAPE_SEQUENCE =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: matching escape sequences is the point
	/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;

export function cutAtWord(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const cut = text.slice(0, max - 1);
	const lastSpace = cut.lastIndexOf(" ");
	if (lastSpace > 0) {
		return `${cut.slice(0, lastSpace)}…`;
	}
	return `${cut}…`;
}

export function isHttpUrl(value: unknown): value is string {
	if (typeof value !== "string") {
		return false;
	}
	// Refuse space and control characters
	if (/\s/.test(value) || hasControlCharacter(value)) {
		return false;
	}
	const parsed = URL.parse(value);
	if (parsed === null) {
		return false;
	}
	return parsed.protocol === "http:" || parsed.protocol === "https:";
}

export function linkLabel(item: unknown, place: string): string {
	if (!isJsonObject(item)) {
		return place;
	}
	if (isHttpUrl(item.url)) {
		return item.url;
	}
	if (hasText(item.title) && !hasControlCharacter(item.title)) {
		return `"${item.title}"`;
	}
	return place;
}

function isNameList(value: unknown) {
	if (!Array.isArray(value)) {
		return false;
	}
	return value.every((name) => hasText(name));
}

function isTrackingParameter(name: string) {
	const lower = name.toLowerCase();
	return lower.startsWith("utm_") || TRACKING_PARAMETERS.includes(lower);
}

export function normalizeUrl(url: string): string {
	const parsed = URL.parse(url);
	if (
		parsed === null ||
		(parsed.protocol !== "http:" && parsed.protocol !== "https:")
	) {
		return url;
	}
	const host = parsed.host.replace(/^www\./, "");
	let path = parsed.pathname;
	if (path.endsWith("/")) {
		path = path.slice(0, -1);
	}
	const kept = new URLSearchParams();
	for (const [name, value] of parsed.searchParams) {
		if (!isTrackingParameter(name)) {
			kept.append(name, value);
		}
	}
	let query = kept.toString();
	if (query !== "") {
		query = `?${query}`;
	}
	return `https://${host}${path}${query}`;
}

const LINK_KEYS = ["label", "url"];

function linkProblems(links: unknown[]) {
	let unlabelled = false;
	let notHttp = false;
	let extraField = false;
	for (const link of links) {
		if (!isJsonObject(link) || !hasText(link.label) || !hasText(link.url)) {
			unlabelled = true;
			continue;
		}
		if (!isHttpUrl(link.url)) {
			notHttp = true;
		}
		if (Object.keys(link).some((key) => !LINK_KEYS.includes(key))) {
			extraField = true;
		}
	}
	const problems = [];
	if (unlabelled) {
		problems.push("every link needs a label and a url");
	}
	if (notHttp) {
		problems.push("a link's url must be http or https");
	}
	if (extraField) {
		problems.push('a link holds only "label" and "url"');
	}
	return problems;
}

function controlCharacterProblems(entry: JsonObject) {
	const problems = [];
	if (typeof entry.title === "string" && hasControlCharacter(entry.title)) {
		problems.push("title holds a control character");
	}
	if (typeof entry.source === "string" && hasControlCharacter(entry.source)) {
		problems.push("source holds a control character");
	}
	if (
		Array.isArray(entry.authors) &&
		entry.authors.some(
			(name) => typeof name === "string" && hasControlCharacter(name),
		)
	) {
		problems.push("an author's name holds a control character");
	}
	return problems;
}

function isOver(value: unknown, cap: number) {
	return typeof value === "string" && value.length > cap;
}

function capProblems(entry: JsonObject) {
	const problems = [];
	for (const [field, cap] of CAPPED_FIELDS) {
		if (isOver(entry[field], cap)) {
			problems.push(`${field} is over ${cap} characters`);
		}
	}
	if (Array.isArray(entry.authors)) {
		if (entry.authors.length > MAX_AUTHORS) {
			problems.push(`authors holds more than ${MAX_AUTHORS} names`);
		}
		if (entry.authors.some((name) => isOver(name, FIELD_CAPS.authorName))) {
			problems.push(
				`an author's name is over ${FIELD_CAPS.authorName} characters`,
			);
		}
	}
	if (Array.isArray(entry.links)) {
		if (entry.links.length > MAX_LINKS) {
			problems.push(`links holds more than ${MAX_LINKS} links`);
		}
		for (const link of entry.links) {
			if (!isJsonObject(link)) {
				continue;
			}
			if (isOver(link.label, FIELD_CAPS.linkLabel)) {
				problems.push(
					`a link's label is over ${FIELD_CAPS.linkLabel} characters`,
				);
			}
			if (isOver(link.url, FIELD_CAPS.url)) {
				problems.push(`a link's url is over ${FIELD_CAPS.url} characters`);
			}
		}
	}
	if (isJsonObject(entry.figure)) {
		for (const field of ["src", "from"]) {
			if (isOver(entry.figure[field], FIELD_CAPS.url)) {
				problems.push(`figure.${field} is over ${FIELD_CAPS.url} characters`);
			}
		}
	}
	return problems;
}

function schemaProblems(entry: JsonObject, mode: CheckMode) {
	const problems = [];
	if (entry.id === undefined) {
		if (mode === "check") {
			problems.push("id is missing");
		}
	} else if (typeof entry.url === "string" && entry.id !== `url:${entry.url}`) {
		problems.push("id doesn't match the url");
	}
	if (!ADDED_TYPES.includes(entry.type)) {
		problems.push("type must be news, article or report");
	}
	if (!hasText(entry.title)) {
		problems.push("title is missing");
	}
	if (entry.authors !== undefined && !isNameList(entry.authors)) {
		problems.push("authors must be a list of names");
	}
	if (isAbsent(entry.published)) {
		problems.push("published is missing");
	} else if (
		typeof entry.published !== "string" ||
		!DATE_FORMAT.test(entry.published)
	) {
		problems.push("published must be YYYY-MM-DD");
	} else if (!isRealDate(entry.published)) {
		problems.push("published is not a real date");
	}
	if (!hasText(entry.source)) {
		problems.push("source is missing");
	}
	if (isAbsent(entry.url)) {
		problems.push("url is missing");
	} else if (!isHttpUrl(entry.url)) {
		problems.push("url must be http or https");
	}
	if (entry.links !== undefined) {
		if (Array.isArray(entry.links)) {
			for (const problem of linkProblems(entry.links)) {
				problems.push(problem);
			}
		} else {
			problems.push("links must be a list");
		}
	}
	if (mode === "add") {
		for (const problem of controlCharacterProblems(entry)) {
			problems.push(problem);
		}
	}
	if (
		entry.description !== undefined &&
		typeof entry.description !== "string"
	) {
		problems.push("description must be text");
	}
	if (entry.figure !== undefined) {
		for (const problem of labFigureProblems(entry, mode)) {
			problems.push(problem);
		}
	}
	if (entry.ad_hoc !== undefined && entry.ad_hoc !== true) {
		problems.push("ad_hoc must be true");
	}
	for (const key of Object.keys(entry)) {
		if (!SCHEMA_KEYS.includes(key)) {
			problems.push(`"${key}" is not in the schema`);
		}
	}
	for (const problem of capProblems(entry)) {
		problems.push(problem);
	}
	return problems;
}

const FIGURE_SITE = "https://arxiv.org/html/";

function figureProblems(figure: unknown) {
	if (!isJsonObject(figure)) {
		return ["figure must hold a src and where it is from"];
	}
	const problems = [];
	if (typeof figure.src !== "string" || !figure.src.startsWith(FIGURE_SITE)) {
		problems.push(`figure.src must start with ${FIGURE_SITE}`);
	}
	if (figure.from !== undefined && !isHttpUrl(figure.from)) {
		problems.push("figure.from must be http or https");
	}
	if (isOver(figure.caption, FIELD_CAPS.caption)) {
		problems.push(`figure.caption is over ${FIELD_CAPS.caption} characters`);
	}
	return problems;
}

function cameraReadyProblems(value: unknown) {
	if (!isJsonObject(value)) {
		return ["camera_ready must hold a url, a venue and where it was read"];
	}
	const problems = [];
	if (!isHttpUrl(value.url) || !value.url.startsWith("https:")) {
		problems.push("camera_ready.url must be https");
	}
	if (!hasText(value.venue)) {
		problems.push("camera_ready.venue is missing");
	}
	if (isOver(value.venue, FIELD_CAPS.venue)) {
		problems.push(`camera_ready.venue is over ${FIELD_CAPS.venue} characters`);
	}
	if (!isHttpUrl(value.from)) {
		problems.push("camera_ready.from must be http or https");
	}
	if (value.doi !== undefined && !isDoi(value.doi)) {
		problems.push("camera_ready.doi must be a DOI, 10.<registrant>/<suffix>");
	}
	for (const field of ["url", "from", "doi"]) {
		if (isOver(value[field], FIELD_CAPS.url)) {
			problems.push(
				`camera_ready.${field} is over ${FIELD_CAPS.url} characters`,
			);
		}
	}
	return problems;
}

export function isHttpsUrl(value: unknown): value is string {
	return isHttpUrl(value) && value.startsWith("https:");
}

function preprintProblems(value: unknown) {
	if (!isJsonObject(value)) {
		return ["preprint must hold a server and a url"];
	}
	const problems = [];
	if (!hasText(value.server)) {
		problems.push("preprint.server is missing");
	}
	if (!isHttpsUrl(value.url)) {
		problems.push("preprint.url must be https");
	}
	if (value.pdf !== undefined && !isHttpsUrl(value.pdf)) {
		problems.push("preprint.pdf must be https");
	}
	if (value.doi !== undefined && !isDoi(value.doi)) {
		problems.push("preprint.doi must be a DOI, 10.<registrant>/<suffix>");
	}
	if (isOver(value.server, FIELD_CAPS.source)) {
		problems.push(`preprint.server is over ${FIELD_CAPS.source} characters`);
	}
	for (const field of ["url", "pdf", "doi"]) {
		if (isOver(value[field], FIELD_CAPS.url)) {
			problems.push(`preprint.${field} is over ${FIELD_CAPS.url} characters`);
		}
	}
	return problems;
}

function isDoi(value: unknown) {
	return (
		typeof value === "string" && /^10\.[^\s\p{Cc}]+\/[^\s\p{Cc}]+$/u.test(value)
	);
}

function labFigureProblems(entry: JsonObject, mode: CheckMode) {
	if (mode === "add") {
		return ["a figure comes from scripts/scout/web/post-figure.ts"];
	}
	const figure = entry.figure;
	if (!isJsonObject(figure)) {
		return ["figure must hold a src and where it is from"];
	}
	const problems = [];
	if (
		typeof entry.url !== "string" ||
		typeof figure.src !== "string" ||
		!isLabFigure(entry.url, figure.src)
	) {
		problems.push("figure.src must be an image address of the post's lab");
	}
	if (figure.from !== entry.url) {
		problems.push("figure.from must be the post's url");
	}
	for (const field of ["alt", "caption"]) {
		if (figure[field] !== undefined && typeof figure[field] !== "string") {
			problems.push(`figure.${field} must be text`);
		}
		if (isOver(figure[field], FIELD_CAPS.description)) {
			problems.push(
				`figure.${field} is over ${FIELD_CAPS.description} characters`,
			);
		}
	}
	return problems;
}

const ID_PREFIX = /^(arxiv|doi|url):/;

function pageProblems(entry: JsonObject) {
	const problems = [];
	if (!hasText(entry.id)) {
		problems.push("id is missing");
	} else if (!ID_PREFIX.test(entry.id)) {
		problems.push("id must start with arxiv:, doi: or url:");
	}
	if (!hasText(entry.title)) {
		problems.push("title is missing");
	}
	for (const problem of controlCharacterProblems(entry)) {
		problems.push(problem);
	}
	if (!hasText(entry.type)) {
		problems.push("type is missing");
	}
	if (entry.published !== undefined && !isDay(entry.published)) {
		problems.push("published must be YYYY-MM-DD");
	}
	if (entry.authors !== undefined && !isNameList(entry.authors)) {
		problems.push("authors must be a list of names");
	}
	if (entry.url !== undefined && !isHttpUrl(entry.url)) {
		problems.push("url must be http or https");
	}
	if (entry.links !== undefined) {
		if (Array.isArray(entry.links)) {
			for (const problem of linkProblems(entry.links)) {
				problems.push(problem);
			}
		} else {
			problems.push("links must be a list");
		}
	}
	for (const field of ["venue_source", "pick_source"]) {
		if (entry[field] !== undefined && !isHttpUrl(entry[field])) {
			problems.push(`${field} must be http or https`);
		}
	}
	if (entry.camera_ready !== undefined) {
		for (const problem of cameraReadyProblems(entry.camera_ready)) {
			problems.push(problem);
		}
	}
	if (entry.camera_ready_pdf !== undefined) {
		if (!isHttpsUrl(entry.camera_ready_pdf)) {
			problems.push("camera_ready_pdf must be https");
		}
		if (isOver(entry.camera_ready_pdf, FIELD_CAPS.url)) {
			problems.push(`camera_ready_pdf is over ${FIELD_CAPS.url} characters`);
		}
	}
	if (entry.preprint !== undefined) {
		for (const problem of preprintProblems(entry.preprint)) {
			problems.push(problem);
		}
	}
	if (entry.openalex !== undefined) {
		for (const problem of openalexProblems(entry.openalex)) {
			problems.push(problem);
		}
	}
	if (entry.figure !== undefined) {
		for (const problem of figureProblems(entry.figure)) {
			problems.push(problem);
		}
	}
	for (const problem of capProblems(entry)) {
		problems.push(problem);
	}
	return problems;
}

export function entryProblems(entry: unknown, mode: CheckMode): string[] {
	if (!isJsonObject(entry)) {
		return ["entry is not an object"];
	}
	if (mode === "add" && entry.type === "paper") {
		return ["papers come from scripts/scout/arxiv/arxiv.ts"];
	}
	if (mode === "add" || ADDED_TYPES.includes(entry.type)) {
		return schemaProblems(entry, mode);
	}
	return pageProblems(entry);
}
