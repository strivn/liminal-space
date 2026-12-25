import { normalizeId } from "./arxiv-id.ts";
import { FIELD_CAPS, MAX_AUTHORS } from "./entry-checks.ts";
import { isJsonObject, type JsonObject } from "./narrow.ts";
import { type Check, overCap, problemsIn } from "./problems.ts";
import { hasControlCharacter, hasText, isHttpsUrl } from "./text.ts";

export type PublishedClaim = {
	url: string;
	pdf?: string;
	venue: string;
};

export type PaperClaim = {
	title: string;
	authors: string[];
	venue: string;
	url: string;
	doi?: string;
	abstract?: string;
	published?: PublishedClaim;
};

export const MAX_DOI_CHARS = 200;

const BARE_DOI = /^10\.\S+\/\S+$/;
const DOI_LINK = /^https?:\/\/(?:dx\.)?doi\.org\/(10\.\S+)$/i;

export function doiOfLink(text: string): string | null {
	return text.match(DOI_LINK)?.[1] ?? null;
}

export function arxivPaperOf(claim: Pick<PaperClaim, "url" | "doi">) {
	const fromDoi = claim.doi?.match(/^10\.48550\/arxiv\.(.+)$/i);
	if (fromDoi?.[1] !== undefined) {
		return `the arXiv id ${normalizeId(fromDoi[1])}`;
	}
	const page = URL.parse(claim.url);
	if (page === null || !/(^|\.)arxiv\.org$/i.test(page.hostname)) {
		return null;
	}
	const fromPath = page.pathname.match(/^\/(?:abs|pdf|html)\/(.+?)(?:\.pdf)?$/);
	if (fromPath?.[1] !== undefined) {
		return `the arXiv id ${normalizeId(fromPath[1])}`;
	}
	return `the arXiv address ${claim.url}`;
}

function textCheck(name: string, value: unknown, cap: number): Check {
	if (!hasText(value)) {
		return `${name} must be text`;
	}
	return (
		overCap(name, value, cap) ||
		(hasControlCharacter(value) && `${name} holds a control character`)
	);
}

function httpsCheck(name: string, value: unknown): Check {
	if (!isHttpsUrl(value)) {
		return `${name} must be an https address`;
	}
	return overCap(name, value, FIELD_CAPS.url);
}

function extraKeysCheck(name: string, value: JsonObject, keys: string[]) {
	const extra = Object.keys(value).filter((key) => !keys.includes(key));
	return extra.length > 0 && `${name} doesn't take: ${extra.join(", ")}`;
}

function publishedCheck(value: unknown): Check {
	if (!isJsonObject(value)) {
		return "published must hold a url and a venue";
	}
	return [
		httpsCheck("published.url", value.url),
		textCheck("published.venue", value.venue, FIELD_CAPS.source),
		value.pdf !== undefined && httpsCheck("published.pdf", value.pdf),
		extraKeysCheck("published", value, ["url", "pdf", "venue"]),
	];
}

function doiCheck(doi: unknown): Check {
	if (typeof doi === "string" && doiOfLink(doi) !== null) {
		return "doi must be the DOI itself, not a link";
	}
	if (typeof doi === "string" && !BARE_DOI.test(doi)) {
		return "doi must look like 10.1145/3442188.3445922";
	}
	return textCheck("doi", doi, MAX_DOI_CHARS);
}

function abstractCheck(abstract: unknown): Check {
	if (typeof abstract !== "string") {
		return "abstract must be text";
	}
	return overCap("abstract", abstract, FIELD_CAPS.abstract);
}

function authorsCheck(authors: unknown): Check {
	if (
		!Array.isArray(authors) ||
		authors.length === 0 ||
		authors.length > MAX_AUTHORS
	) {
		return `authors must be a list of 1 to ${MAX_AUTHORS} names`;
	}
	return authors.map((name) =>
		textCheck("an author's name", name, FIELD_CAPS.authorName),
	);
}

const CLAIM_KEYS = [
	"title",
	"authors",
	"venue",
	"url",
	"doi",
	"abstract",
	"published",
];

export function paperClaimOf(value: unknown): PaperClaim | string[] {
	if (!isJsonObject(value)) {
		return ["a paper must be an object"];
	}
	const { doi, abstract, published } = value;
	const problems = problemsIn([
		textCheck("title", value.title, FIELD_CAPS.title),
		textCheck("venue", value.venue, FIELD_CAPS.source),
		textCheck("url", value.url, FIELD_CAPS.url),
		doi !== undefined && doiCheck(doi),
		abstract !== undefined && abstractCheck(abstract),
		published !== undefined && publishedCheck(published),
		authorsCheck(value.authors),
		extraKeysCheck("a paper", value, CLAIM_KEYS),
	]);
	return problems.length > 0 ? [...new Set(problems)] : (value as PaperClaim);
}
