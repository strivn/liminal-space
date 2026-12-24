import { decodeHTML } from "entities";
import { cleanText } from "../../../shared/clean-text.ts";
import { FIELD_CAPS } from "../../../shared/entry-checks.ts";
import { isJsonObject } from "../../../shared/narrow.ts";
import { cutAtWord, isHttpUrl } from "../../../shared/text.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import {
	attribute,
	between,
	htmlToText,
	tagCursor,
	tagsNamed,
} from "../../lib/html.ts";
import { request } from "../../lib/http.ts";

const POPETS_BASE = process.env.POPETS_BASE || "https://petsymposium.org";
const ACL_ANTHOLOGY_BASE =
	process.env.ACL_ANTHOLOGY_BASE || "https://aclanthology.org";
const AAAI_OJS_BASE = process.env.AAAI_OJS_BASE || "https://ojs.aaai.org";
export function crossrefApi(): string {
	return process.env.CROSSREF_API || "https://api.crossref.org";
}

export function doiBase(): string {
	return process.env.DOI_BASE || CONSTANTS.doiBase;
}

type IndexFormat = "popets" | "anthology" | "ojs";

export type ProceedingsSite = {
	source: string;
	note: string;
	format: IndexFormat;
	indexUrls: string[];
	issueLabel: string | null;
};

export type IndexPaper = { title: string; url: string };

type PagePaper = {
	title: string;
	authors: string[];
	published: string;
	abstract: string;
	pdf: string | null;
	doi: string | null;
};

export type ProceedingsPaper = {
	id: string;
	title: string;
	authors: string[];
	published: string;
	abstract: string;
	url: string;
	pdf: string | null;
	source: string;
	note: string;
	venueSource: string;
};

export function proceedingsOf(
	venue: string,
	listUrl: string,
): ProceedingsSite | null {
	const found = listUrl.match(/20\d\d/);
	if (found === null) {
		return null;
	}
	const year = found[0];
	if (venue === "PETS") {
		return {
			source: "PoPETs",
			note: `PETS ${year}`,
			format: "popets",
			indexUrls: [`${POPETS_BASE}/popets/${year}/`],
			issueLabel: null,
		};
	}
	if (venue === "ACL") {
		return {
			source: "ACL Anthology",
			note: `ACL ${year}`,
			format: "anthology",
			indexUrls: [
				`${ACL_ANTHOLOGY_BASE}/volumes/${year}.acl-long/`,
				`${ACL_ANTHOLOGY_BASE}/volumes/${year}.acl-short/`,
			],
			issueLabel: null,
		};
	}
	if (venue === "ACL Findings") {
		return {
			source: "ACL Anthology",
			note: `ACL Findings ${year}`,
			format: "anthology",
			indexUrls: [`${ACL_ANTHOLOGY_BASE}/volumes/${year}.findings-acl/`],
			issueLabel: null,
		};
	}
	if (venue === "AIES") {
		return {
			source: "AAAI",
			note: `AIES ${year}`,
			format: "ojs",
			indexUrls: [`${AAAI_OJS_BASE}/index.php/AIES/issue/archive`],
			issueLabel: `AIES-${year.slice(2)}`,
		};
	}
	return null;
}

function htmlText(html: string) {
	return htmlToText(html).replace(/\s+/g, " ").trim();
}

function absolute(href: string, pageUrl: string) {
	const parsed = URL.parse(decodeHTML(href), pageUrl);
	if (parsed === null) {
		return null;
	}
	return parsed.href;
}

// How a title link sits
type LinkShape = {
	// The <a> tag, capturing href
	link: RegExp;
	before: (lead: string) => boolean;
	// Right after </a>
	after: string;
};

const POPETS_TITLE: LinkShape = {
	link: /^<a href="([^"]+\.php)">$/,
	before: (lead) => lead.endsWith("<li><b>"),
	after: "</b>",
};
const ANTHOLOGY_TITLE: LinkShape = {
	link: /^<a class=["']?align-middle["']? href=["']?([^"' >]+)["']?>$/,
	before: (lead) => lead.endsWith("<strong>"),
	after: "</strong>",
};
const OJS_TITLE: LinkShape = {
	link: /^<a [^>]*href="([^"]+)"[^>]*>$/,
	before: (lead) => lead.trimEnd().endsWith('<h3 class="title">'),
	after: "",
};
const OJS_ISSUE: LinkShape = {
	link: /^<a class="title" href="([^"]+)">$/,
	before: () => true,
	after: "",
};

function linkedPapers(html: string, shape: LinkShape, pageUrl: string) {
	const origin = new URL(pageUrl).origin;
	const papers: IndexPaper[] = [];
	const next = tagCursor(tagsNamed(html, ["a"]));
	for (;;) {
		const link = next(
			(tag) =>
				shape.link.test(tag.text) && shape.before(html.slice(0, tag.start)),
		);
		const linkEnd = next(
			(tag) => tag.text === "</a>" && html.startsWith(shape.after, tag.end),
		);
		if (link === undefined || linkEnd === undefined) {
			return papers;
		}
		const url = absolute(shape.link.exec(link.text)?.[1] || "", pageUrl);
		const title = htmlText(html.slice(link.end, linkEnd.start));
		if (url !== null && title !== "" && new URL(url).origin === origin) {
			papers.push({ title: title, url: url });
		}
	}
}

export function indexPapers(
	format: IndexFormat,
	html: string,
	pageUrl: string,
): IndexPaper[] {
	if (format === "popets") {
		return linkedPapers(html, POPETS_TITLE, pageUrl);
	}
	if (format === "anthology") {
		return linkedPapers(html, ANTHOLOGY_TITLE, pageUrl);
	}
	return linkedPapers(html, OJS_TITLE, pageUrl);
}

export function ojsIssues(
	html: string,
	pageUrl: string,
	label: string,
): string[] {
	return linkedPapers(html, OJS_ISSUE, pageUrl)
		.filter((issue) => issue.title.includes(`(${label})`))
		.map((issue) => issue.url);
}

function citationUrl(value: string, pageUrl: string): string | null {
	const page = URL.parse(pageUrl);
	const onOwnHost = page !== null && value.startsWith(`${page.host}/`);
	return (
		URL.parse(onOwnHost ? `https://${value}` : value, pageUrl)?.href ?? null
	);
}

export function metaTags(html: string) {
	const tags: [string, string][] = [];
	for (const tag of tagsNamed(html, ["meta"])) {
		const name = attribute(tag.text, "name");
		const content = attribute(tag.text, "content");
		if (name !== null && content !== null) {
			tags.push([name, htmlText(content)]);
		}
	}
	return tags;
}

export function metaValues(tags: [string, string][], name: string) {
	return tags
		.filter((tag) => tag[0] === name && tag[1] !== "")
		.map((tag) => tag[1]);
}

export function firstMeta(tags: [string, string][], names: string[]) {
	for (const name of names) {
		const value = metaValues(tags, name)[0];
		if (value !== undefined) {
			return value;
		}
	}
	return null;
}

function pageDate(value: string | null) {
	if (value === null) {
		return "";
	}
	const parts = value.match(/^(\d{4})(?:[/-](\d{1,2}))?(?:[/-](\d{1,2}))?/);
	if (parts === null) {
		return "";
	}
	let date = parts[1] || "";
	if (parts[2] !== undefined) {
		date += `-${parts[2].padStart(2, "0")}`;
	}
	if (parts[3] !== undefined) {
		date += `-${parts[3].padStart(2, "0")}`;
	}
	return date;
}

function bareDoi(value: string) {
	return value.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
}

// PDF from the page's tags
export function citationPdf(tags: [string, string][], pageUrl: string) {
	const pdf = firstMeta(tags, ["citation_pdf_url", "bepress_citation_pdf_url"]);
	return pdf === null ? null : citationUrl(pdf, pageUrl);
}

export function pagePaper(html: string, pageUrl: string): PagePaper | null {
	const tags = metaTags(html);
	const title = firstMeta(tags, ["citation_title", "DC.Title"]);
	if (title === null) {
		return null;
	}
	let authors = metaValues(tags, "citation_author");
	if (authors.length === 0) {
		authors = metaValues(tags, "DC.Creator.PersonalName");
	}
	let abstract = firstMeta(tags, ["citation_abstract", "DC.Description"]);
	if (abstract === null) {
		const blockStart = html.indexOf('<div class="card-body acl-abstract">');
		const block =
			blockStart === -1
				? null
				: between(html.slice(blockStart), "<span>", "</span>");
		const paragraph = between(html, "<p><b>Abstract:</b>", "</p>");
		if (block !== null) {
			abstract = htmlText(block);
		} else if (paragraph !== null) {
			abstract = htmlText(paragraph);
		}
	}
	let pdf = firstMeta(tags, ["citation_pdf_url"]);
	if (pdf !== null) {
		pdf = citationUrl(pdf, pageUrl);
		// Skip javascript: and data: URLs
		if (!isHttpUrl(pdf)) {
			pdf = null;
		}
	}
	let doi = firstMeta(tags, ["citation_doi", "DC.Identifier.DOI"]);
	if (doi === null) {
		const link = html.match(
			/<b>DOI:<\/b>\s*<a href="https?:\/\/(?:dx\.)?doi\.org\/(10\.[^"]+)"/,
		);
		if (link !== null) {
			doi = decodeHTML(link[1] || "");
		}
	}
	if (doi !== null) {
		doi = bareDoi(doi);
	}
	return {
		title: title,
		authors: authors,
		published: pageDate(
			firstMeta(tags, [
				"citation_publication_date",
				"citation_date",
				"DC.Date.issued",
			]),
		),
		abstract: abstract || "",
		pdf: pdf,
		doi: doi,
	};
}

export function paperId(page: PagePaper, pageUrl: string): string {
	if (page.doi !== null) {
		return `doi:${page.doi}`;
	}
	return `url:${pageUrl}`;
}

// Keys follow written order
export function proceedingsEntry(
	paper: ProceedingsPaper,
): Record<string, unknown> {
	const entry: Record<string, unknown> = {
		id: paper.id,
		type: "paper",
		title: paper.title,
		authors: paper.authors,
	};
	// Only full days are kept
	if (/^\d{4}-\d{2}-\d{2}$/.test(paper.published)) {
		entry.published = paper.published;
	}
	entry.source = paper.source;
	entry.url = paper.url;
	if (paper.pdf !== null) {
		entry.links = [{ label: "PDF", url: paper.pdf }];
	}
	entry.abstract = paper.abstract;
	entry.venue = cutAtWord(paper.note, FIELD_CAPS.venue);
	entry.venue_source = paper.venueSource;
	return entry;
}

function firstText(field: unknown) {
	if (!Array.isArray(field) || typeof field[0] !== "string") {
		return "";
	}
	return htmlText(field[0]);
}

function authorName(author: unknown) {
	if (!isJsonObject(author)) {
		return "";
	}
	if (typeof author.name === "string") {
		return htmlText(author.name);
	}
	return htmlText(`${author.given || ""} ${author.family || ""}`);
}

function crossrefDate(published: unknown) {
	if (!isJsonObject(published) || !Array.isArray(published["date-parts"])) {
		return null;
	}
	const parts = published["date-parts"][0];
	if (
		!Array.isArray(parts) ||
		parts.length === 0 ||
		parts.length > 3 ||
		!parts.every((part) => Number.isInteger(part))
	) {
		return null;
	}
	return parts.map((part) => String(part).padStart(2, "0")).join("-");
}

// Keys follow written order
export function crossrefEntry(
	record: unknown,
	doi: string,
	site: string | null = null,
): Record<string, unknown> | null {
	if (!isJsonObject(record)) {
		return null;
	}
	const title = firstText(record.title);
	let authors: string[] = [];
	if (Array.isArray(record.author)) {
		authors = record.author.map(authorName).filter((name) => name !== "");
	}
	if (title === "" || authors.length === 0) {
		return null;
	}
	const entry: Record<string, unknown> = {
		id: `doi:${doi}`,
		type: "paper",
		title: title,
		authors: authors,
	};
	// Only full days are kept
	const published = crossrefDate(record.published);
	if (published !== null && published.length === "YYYY-MM-DD".length) {
		entry.published = published;
	}
	const journal = firstText(record["container-title"]);
	if (journal !== "") {
		entry.source = journal;
	} else if (site !== null) {
		entry.source = site;
	}
	entry.url = `${CONSTANTS.doiBase}/${doi}`;
	if (typeof record.abstract === "string") {
		const abstract = cleanText(record.abstract, "markup");
		if (abstract !== "") {
			entry.abstract = abstract;
		}
	}
	return entry;
}

export function publishedAfter(published: string, day: string): boolean {
	return published > day.slice(0, published.length);
}

export type CrossrefAnswer =
	| {
			entry: Record<string, unknown>;
			published: string | null;
			subtitle: string;
	  }
	| { missing: "not found" | "incomplete" }
	| { problem: string };

export function siteOf(url: string): string | null {
	const host = URL.parse(url)?.hostname;
	if (host === undefined || host === "") {
		return null;
	}
	return host.replace(/^www\./, "");
}

// Escape parts, reject dot segments
export function doiPath(doi: string): string | null {
	const parts = doi.split("/");
	if (parts.some((part) => part === "." || part === "..")) {
		return null;
	}
	return parts.map(encodeURIComponent).join("/");
}

async function doiSite(doi: string): Promise<string | null> {
	const path = doiPath(doi);
	if (path === null) {
		return null;
	}
	const resolver = `${doiBase()}/${path}`;
	const response = await request(resolver);
	if ("problem" in response || new URL(response.finalUrl).href === resolver) {
		return null;
	}
	return siteOf(response.finalUrl);
}

export async function crossrefPaper(
	doi: string,
	withSite = true,
): Promise<CrossrefAnswer> {
	const path = doiPath(doi);
	if (path === null) {
		return { missing: "not found" };
	}
	const url = `${crossrefApi()}/works/${path}`;
	const response = await request(url);
	if ("problem" in response) {
		return { problem: `${response.problem} (${url})` };
	}
	if (response.status === 404) {
		return { missing: "not found" };
	}
	if (!response.ok) {
		return { problem: `answered HTTP ${response.status} (${url})` };
	}
	let answer: unknown;
	try {
		answer = JSON.parse(response.text());
	} catch {
		return { problem: `answered with something that isn't JSON (${url})` };
	}
	if (!isJsonObject(answer)) {
		return { missing: "incomplete" };
	}
	if (!isJsonObject(answer.message)) {
		return { missing: "incomplete" };
	}
	let site: string | null = null;
	if (withSite && firstText(answer.message["container-title"]) === "") {
		site = await doiSite(doi);
	}
	const entry = crossrefEntry(answer.message, doi, site);
	if (entry === null) {
		return { missing: "incomplete" };
	}
	return {
		entry: entry,
		published: crossrefDate(answer.message.published),
		subtitle: firstText(answer.message.subtitle),
	};
}
