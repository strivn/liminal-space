import { isLabFigure } from "./lab-figures.ts";
import { isJsonObject, type JsonObject } from "./narrow.ts";
import { openalexProblems } from "./openalex.ts";
import { type Check, isOver, overCap, problemsIn } from "./problems.ts";
import {
	DATE_FORMAT,
	hasControlCharacter,
	hasText,
	isDay,
	isHttpsUrl,
	isHttpUrl,
	isRealDate,
} from "./text.ts";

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

function isAbsent(value: unknown) {
	if (value === undefined || value === null) {
		return true;
	}
	return typeof value === "string" && value.trim() === "";
}

const LINK_KEYS = ["label", "url"];

function holdsControlCharacter(value: unknown) {
	return typeof value === "string" && hasControlCharacter(value);
}

function isLabelledLink(link: unknown): link is { label: string; url: string } {
	return isJsonObject(link) && hasText(link.label) && hasText(link.url);
}

function linksCheck(links: unknown): Check {
	if (links === undefined) {
		return false;
	}
	if (!Array.isArray(links)) {
		return "links must be a list";
	}
	const labelled = links.filter(isLabelledLink);
	return [
		labelled.length < links.length && "every link needs a label and a url",
		!labelled.every((link) => isHttpUrl(link.url)) &&
			"a link's url must be http or https",
		labelled.some((link) =>
			Object.keys(link).some((key) => !LINK_KEYS.includes(key)),
		) && 'a link holds only "label" and "url"',
	];
}

function authorsCheck(authors: unknown): Check {
	return (
		authors !== undefined &&
		!(Array.isArray(authors) && authors.every(hasText)) &&
		"authors must be a list of names"
	);
}

function controlCharacterCheck(entry: JsonObject): Check {
	const authors = Array.isArray(entry.authors) ? entry.authors : [];
	return [
		holdsControlCharacter(entry.title) && "title holds a control character",
		holdsControlCharacter(entry.source) && "source holds a control character",
		authors.some(holdsControlCharacter) &&
			"an author's name holds a control character",
	];
}

function capsCheck(entry: JsonObject): Check {
	const authors = Array.isArray(entry.authors) ? entry.authors : [];
	const links = Array.isArray(entry.links) ? entry.links : [];
	const figure = isJsonObject(entry.figure) ? entry.figure : {};
	return [
		CAPPED_FIELDS.map(([field, cap]) => overCap(field, entry[field], cap)),
		authors.length > MAX_AUTHORS &&
			`authors holds more than ${MAX_AUTHORS} names`,
		authors.some((name) => isOver(name, FIELD_CAPS.authorName)) &&
			`an author's name is over ${FIELD_CAPS.authorName} characters`,
		links.length > MAX_LINKS && `links holds more than ${MAX_LINKS} links`,
		links.map(
			(link) =>
				isJsonObject(link) && [
					overCap("a link's label", link.label, FIELD_CAPS.linkLabel),
					overCap("a link's url", link.url, FIELD_CAPS.url),
				],
		),
		overCap("figure.src", figure.src, FIELD_CAPS.url),
		overCap("figure.from", figure.from, FIELD_CAPS.url),
	];
}

function publishedCheck(published: unknown): Check {
	if (isAbsent(published)) {
		return "published is missing";
	}
	if (typeof published !== "string" || !DATE_FORMAT.test(published)) {
		return "published must be YYYY-MM-DD";
	}
	return !isRealDate(published) && "published is not a real date";
}

function addedIdCheck(entry: JsonObject, mode: CheckMode): Check {
	if (entry.id === undefined) {
		return mode === "check" && "id is missing";
	}
	return (
		typeof entry.url === "string" &&
		entry.id !== `url:${entry.url}` &&
		"id doesn't match the url"
	);
}

function addedUrlCheck(url: unknown): Check {
	if (isAbsent(url)) {
		return "url is missing";
	}
	return !isHttpUrl(url) && "url must be http or https";
}

function addedItemCheck(entry: JsonObject, mode: CheckMode): Check {
	const { description, ad_hoc } = entry;
	return [
		addedIdCheck(entry, mode),
		!ADDED_TYPES.includes(entry.type) && "type must be news, article or report",
		!hasText(entry.title) && "title is missing",
		authorsCheck(entry.authors),
		publishedCheck(entry.published),
		!hasText(entry.source) && "source is missing",
		addedUrlCheck(entry.url),
		linksCheck(entry.links),
		mode === "add" && controlCharacterCheck(entry),
		description !== undefined &&
			typeof description !== "string" &&
			"description must be text",
		entry.figure !== undefined && labFigureCheck(entry, mode),
		ad_hoc !== undefined && ad_hoc !== true && "ad_hoc must be true",
		Object.keys(entry)
			.filter((key) => !SCHEMA_KEYS.includes(key))
			.map((key) => `"${key}" is not in the schema`),
		capsCheck(entry),
	];
}

const FIGURE_SITE = "https://arxiv.org/html/";

function paperFigureCheck(figure: unknown): Check {
	if (!isJsonObject(figure)) {
		return "figure must hold a src and where it is from";
	}
	const { src, from, caption } = figure;
	return [
		!(typeof src === "string" && src.startsWith(FIGURE_SITE)) &&
			`figure.src must start with ${FIGURE_SITE}`,
		from !== undefined &&
			!isHttpUrl(from) &&
			"figure.from must be http or https",
		overCap("figure.caption", caption, FIELD_CAPS.caption),
	];
}

function labFigureCheck(entry: JsonObject, mode: CheckMode): Check {
	if (mode === "add") {
		return "a figure comes from scripts/scout/web/post-figure.ts";
	}
	const { url, figure } = entry;
	if (!isJsonObject(figure)) {
		return "figure must hold a src and where it is from";
	}
	const { src, from } = figure;
	return [
		!(
			typeof url === "string" &&
			typeof src === "string" &&
			isLabFigure(url, src)
		) && "figure.src must be an image address of the post's lab",
		from !== url && "figure.from must be the post's url",
		["alt", "caption"].map((field) => [
			figure[field] !== undefined &&
				typeof figure[field] !== "string" &&
				`figure.${field} must be text`,
			overCap(`figure.${field}`, figure[field], FIELD_CAPS.description),
		]),
	];
}

const DOI = /^10\.[^\s\p{Cc}]+\/[^\s\p{Cc}]+$/u;

function doiCheck(name: string, doi: unknown): Check {
	return (
		doi !== undefined &&
		!(typeof doi === "string" && DOI.test(doi)) &&
		`${name} must be a DOI, 10.<registrant>/<suffix>`
	);
}

function cameraReadyCheck(value: unknown): Check {
	if (!isJsonObject(value)) {
		return "camera_ready must hold a url, a venue and where it was read";
	}
	return [
		!isHttpsUrl(value.url) && "camera_ready.url must be https",
		!hasText(value.venue) && "camera_ready.venue is missing",
		overCap("camera_ready.venue", value.venue, FIELD_CAPS.venue),
		!isHttpUrl(value.from) && "camera_ready.from must be http or https",
		doiCheck("camera_ready.doi", value.doi),
		["url", "from", "doi"].map((field) =>
			overCap(`camera_ready.${field}`, value[field], FIELD_CAPS.url),
		),
	];
}

function preprintCheck(value: unknown): Check {
	if (!isJsonObject(value)) {
		return "preprint must hold a server and a url";
	}
	return [
		!hasText(value.server) && "preprint.server is missing",
		!isHttpsUrl(value.url) && "preprint.url must be https",
		value.pdf !== undefined &&
			!isHttpsUrl(value.pdf) &&
			"preprint.pdf must be https",
		doiCheck("preprint.doi", value.doi),
		overCap("preprint.server", value.server, FIELD_CAPS.source),
		["url", "pdf", "doi"].map((field) =>
			overCap(`preprint.${field}`, value[field], FIELD_CAPS.url),
		),
	];
}

const ID_PREFIX = /^(arxiv|doi|url):/;

function storedIdCheck(id: unknown): Check {
	if (!hasText(id)) {
		return "id is missing";
	}
	return !ID_PREFIX.test(id) && "id must start with arxiv:, doi: or url:";
}

function storedPaperCheck(entry: JsonObject): Check {
	const { published, url, camera_ready_pdf: pdf } = entry;
	return [
		storedIdCheck(entry.id),
		!hasText(entry.title) && "title is missing",
		controlCharacterCheck(entry),
		!hasText(entry.type) && "type is missing",
		published !== undefined &&
			!isDay(published) &&
			"published must be YYYY-MM-DD",
		authorsCheck(entry.authors),
		url !== undefined && !isHttpUrl(url) && "url must be http or https",
		linksCheck(entry.links),
		["venue_source", "pick_source"].map(
			(field) =>
				entry[field] !== undefined &&
				!isHttpUrl(entry[field]) &&
				`${field} must be http or https`,
		),
		entry.camera_ready !== undefined && cameraReadyCheck(entry.camera_ready),
		pdf !== undefined && !isHttpsUrl(pdf) && "camera_ready_pdf must be https",
		overCap("camera_ready_pdf", pdf, FIELD_CAPS.url),
		entry.preprint !== undefined && preprintCheck(entry.preprint),
		entry.openalex !== undefined && openalexProblems(entry.openalex),
		entry.figure !== undefined && paperFigureCheck(entry.figure),
		capsCheck(entry),
	];
}

export function entryProblems(entry: unknown, mode: CheckMode): string[] {
	if (!isJsonObject(entry)) {
		return ["entry is not an object"];
	}
	if (mode === "add" && entry.type === "paper") {
		return ["papers come from scripts/scout/arxiv/arxiv.ts"];
	}
	const isAddedItem = mode === "add" || ADDED_TYPES.includes(entry.type);
	return problemsIn(
		isAddedItem ? addedItemCheck(entry, mode) : storedPaperCheck(entry),
	);
}
