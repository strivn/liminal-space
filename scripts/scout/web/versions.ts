// Find papers' published and preprint versions.
// Usage: node scripts/scout/web/versions.ts <digests file>         today's papers
//        node scripts/scout/web/versions.ts <digests file> --all   every paper missing a version
// Tests set CROSSREF_API, OPENALEX_API, DOI_BASE, VERSIONS_BASE (where the versions' pages are read from),
// VERSIONS_TIMEOUT_MS and VERSIONS_PAUSE_MS.
import { setTimeout as sleep } from "node:timers/promises";
import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import {
	entryProblems,
	FIELD_CAPS,
	isHttpsUrl,
} from "../../../shared/entry-checks.ts";
import { isLocalHost } from "../../../shared/local-address.ts";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import { readDigests, writeChangedLines } from "../../digests/digests-file.ts";
import { type Fail, failer } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { request } from "../../lib/http.ts";
import { jakartaToday } from "../../lib/run-date.ts";
import { normaliseTitle, titlesMatch } from "../plan/title-match.ts";
import {
	crossrefApi,
	doiBase,
	firstMeta,
	metaTags,
	metaValues,
} from "../proceedings/sites.ts";

const fail: Fail = failer("versions.ts");
const USAGE =
	"usage: node scripts/scout/web/versions.ts <digests file> [--all]";
const PAGE_TIMEOUT_MS = 15_000;
const PAUSE_MS = Number(
	process.env.VERSIONS_PAUSE_MS ?? CONSTANTS.burstDelayMs,
);
// After this long no new paper is started; scout.yml gives the step more time than this.
const BUDGET_MS = 30 * 60_000;
const MAX_ANSWER_BYTES = 5 * 1024 * 1024;
// Pages tried per paper, so one paper costs a bounded number of requests.
const MAX_LOCATIONS = 4;
const OPENALEX_SELECT = "title,doi,locations,authorships";
const FIELDS = ["camera_ready", "camera_ready_pdf", "preprint"] as const;
const ARXIV_DOI_PREFIX = "10.48550/arXiv.";
const ARXIV_ADDRESS =
	/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?$/i;
const ARXIV_DOI = /10\.48550\/arxiv\.(.+)$/i;
const SSRN_DOI = /10\.2139\/ssrn\.(\d+)$/i;
const SSRN_ADDRESS =
	/^https?:\/\/(?:papers\.)?ssrn\.com\/.*abstract_?id=(\d+)/i;
const DOI_ADDRESS = /^https?:\/\/(?:dx\.)?doi\.org\//i;
const DOI_SHAPE = /^10\.[^\s\p{Cc}]+\/[^\s\p{Cc}]+$/u;

// A preprint server's copy of a paper.
export type Preprint = {
	server: string;
	url: string;
	pdf?: string;
	doi?: string;
};

// What was found for one paper; each field only when found.
export type Versions = {
	camera_ready?: { url: string; venue: string; from: string; doi?: string };
	camera_ready_pdf?: string;
	preprint?: Preprint;
};

// What a version's own page says about the paper.
type VersionPage = {
	title: string | null;
	authors: string[];
	pdf: string | null;
	venue: string | null;
};

// An address that may be stored: https, within the cap, not local.
function storable(url: unknown): url is string {
	if (!isHttpsUrl(url) || url.length > FIELD_CAPS.url) {
		return false;
	}
	const host = URL.parse(url)?.hostname;
	return host !== undefined && !isLocalHost(host);
}

// A name's words without accents or case.
function nameWords(name: string) {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.split(/[^\p{L}]+/u)
		.filter((word) => word !== "");
}

// "Given Family" or "Family, Given" as its surname.
function surnameOf(name: string) {
	return nameWords(name.split(",")[0] ?? "").at(-1);
}

// True when a title and the authors name the entry's paper.
function sameWork(entry: JsonObject, title: unknown, authors: string[]) {
	if (typeof entry.title !== "string" || typeof title !== "string") {
		return false;
	}
	if (
		normaliseTitle(entry.title) !== normaliseTitle(title) &&
		!titlesMatch(entry.title, title)
	) {
		return false;
	}
	const first = Array.isArray(entry.authors) ? entry.authors[0] : undefined;
	const surname = typeof first === "string" ? surnameOf(first) : undefined;
	return surname !== undefined && authors.flatMap(nameWords).includes(surname);
}

// A page's address as read: under VERSIONS_BASE when a test sets it.
function pageAddress(url: string) {
	const base = process.env.VERSIONS_BASE;
	if (!base) {
		return url;
	}
	const address = new URL(url);
	return new URL(address.pathname + address.search, base).href;
}

// An answer's text and final address, or null with the reason printed.
async function fetchText(url: string, maxBytes = MAX_ANSWER_BYTES) {
	const answer = await request(url, {
		timeoutMs: Number(process.env.VERSIONS_TIMEOUT_MS || PAGE_TIMEOUT_MS),
		maxBytes: maxBytes,
	});
	if ("problem" in answer) {
		console.error(`versions.ts: ${answer.url} ${answer.problem}`);
		return null;
	}
	if (!answer.ok) {
		console.error(`versions.ts: ${answer.url} answered HTTP ${answer.status}`);
		return null;
	}
	return { text: answer.text(), finalUrl: answer.finalUrl };
}

async function fetchJson(url: string) {
	const answer = await fetchText(url);
	if (answer === null) {
		return null;
	}
	try {
		return JSON.parse(answer.text) as unknown;
	} catch {
		console.error(
			`versions.ts: ${url} answered with something that isn't JSON`,
		);
		return null;
	}
}

function readPage(html: string, pageUrl: string): VersionPage {
	const tags = metaTags(html);
	const pdf = firstMeta(tags, ["citation_pdf_url", "bepress_citation_pdf_url"]);
	return {
		title: firstMeta(tags, [
			"citation_title",
			"bepress_citation_title",
			"DC.Title",
		]),
		authors: [
			...metaValues(tags, "citation_author"),
			...metaValues(tags, "bepress_citation_author"),
		],
		pdf: pdf === null ? null : (URL.parse(pdf, pageUrl)?.href ?? null),
		venue: firstMeta(tags, [
			"citation_journal_title",
			"bepress_citation_journal_title",
			"citation_conference_title",
			"citation_conference",
		]),
	};
}

// A version's page, once it names the entry's paper.
async function versionPage(entry: JsonObject, url: string) {
	const answer = await fetchText(pageAddress(url));
	if (answer === null) {
		return null;
	}
	const page = readPage(answer.text, answer.finalUrl);
	if (!sameWork(entry, page.title, page.authors)) {
		console.error(`versions.ts: ${url} names another paper than ${entry.id}`);
		return null;
	}
	return page;
}

// A DOI as a path: each part escaped, so "#" and "?" never end it.
function doiPath(doi: string) {
	return doi.split("/").map(encodeURIComponent).join("/");
}

// Crossref's record for a DOI.
async function crossrefRecord(doi: string) {
	const answer = await fetchJson(`${crossrefApi()}/works/${doiPath(doi)}`);
	if (!isJsonObject(answer) || !isJsonObject(answer.message)) {
		return null;
	}
	return answer.message;
}

// The PDF address in a Crossref record's links, the version of record first.
function crossrefPdf(record: JsonObject) {
	const links = Array.isArray(record.link)
		? record.link.filter(isJsonObject)
		: [];
	const pdfs = links.filter(
		(link) =>
			link["content-type"] === "application/pdf" ||
			/\/pdf(\/|$)|\.pdf$/i.test(URL.parse(String(link.URL))?.pathname ?? ""),
	);
	pdfs.sort(
		(a, b) =>
			Number(b["content-version"] === "vor") -
			Number(a["content-version"] === "vor"),
	);
	return pdfs.map((link) => link.URL).find(storable);
}

function ssrnPreprint(id: string): Preprint {
	return {
		server: "SSRN",
		url: `https://papers.ssrn.com/sol3/papers.cfm?abstract_id=${id}`,
		pdf: `https://papers.ssrn.com/sol3/Delivery.cfm?abstractid=${id}&mirid=1&type=2`,
	};
}

function arxivPreprint(id: string): Preprint {
	return {
		server: "arXiv",
		url: `https://arxiv.org/abs/${id}`,
		pdf: `https://arxiv.org/pdf/${id}`,
	};
}

// A preprint with its DOI, when it has one.
function withDoi(preprint: Preprint, doi: string | undefined): Preprint {
	if (doi === undefined || !DOI_SHAPE.test(doi)) {
		return preprint;
	}
	return { ...preprint, doi: doi };
}

// The preprint a Crossref posted-content record is, carrying the paper's own DOI.
function recordPreprint(doi: string, record: JsonObject): Preprint | null {
	const ssrn = doi.match(SSRN_DOI)?.[1];
	if (ssrn !== undefined) {
		return withDoi(ssrnPreprint(ssrn), doi);
	}
	const arxiv = doi.match(ARXIV_DOI)?.[1];
	if (arxiv !== undefined) {
		return withDoi(arxivPreprint(arxiv), doi);
	}
	const institution = Array.isArray(record.institution)
		? record.institution.find(isJsonObject)?.name
		: undefined;
	const server = institution ?? record.publisher;
	const url = `${CONSTANTS.doiBase}/${doi}`;
	if (typeof server !== "string" || !storable(url)) {
		return null;
	}
	return withDoi({ server: server.slice(0, FIELD_CAPS.source), url: url }, doi);
}

// A location's addresses.
function addressesOf(location: JsonObject) {
	return [location.landing_page_url, location.pdf_url, location.doi]
		.filter((value) => typeof value === "string")
		.map((value) => value.replace(DOI_ADDRESS, "https://doi.org/"));
}

// A location's own DOI.
function locationDoi(location: JsonObject) {
	const doi = String(location.doi).replace(DOI_ADDRESS, "");
	return DOI_SHAPE.test(doi) ? doi : undefined;
}

// The first id a location's addresses name under a pattern.
function idAt(location: JsonObject, patterns: RegExp[]) {
	for (const address of addressesOf(location)) {
		for (const pattern of patterns) {
			const id = address.match(pattern)?.[1];
			if (id !== undefined) {
				return id;
			}
		}
	}
	return undefined;
}

// The arXiv or SSRN copy among a work's locations, arXiv first, with the DOI its location lists.
function locationsPreprint(locations: JsonObject[]): Preprint | null {
	for (const location of locations) {
		const id = idAt(location, [ARXIV_ADDRESS, ARXIV_DOI]);
		if (id !== undefined) {
			return withDoi(arxivPreprint(id), locationDoi(location));
		}
	}
	for (const location of locations) {
		const id = idAt(location, [SSRN_ADDRESS, SSRN_DOI]);
		if (id !== undefined) {
			return withDoi(ssrnPreprint(id), locationDoi(location));
		}
	}
	return null;
}

// True for a location that is a preprint server's or the paper's own DOI page.
function isOwnLocation(location: JsonObject, ownDoi: string) {
	return addressesOf(location).some(
		(address) =>
			/^https?:\/\/(?:www\.)?(?:arxiv\.org|(?:papers\.)?ssrn\.com)\//i.test(
				address,
			) ||
			ARXIV_DOI.test(address) ||
			address.toLowerCase().endsWith(`doi.org/${ownDoi.toLowerCase()}`),
	);
}

// Locations that may hold a published version, journals and conferences before repositories.
function publishedLocations(locations: JsonObject[], ownDoi: string) {
	const candidates = locations
		.filter((location) => !isOwnLocation(location, ownDoi))
		.filter((location) => storable(location.landing_page_url));
	const rank = (location: JsonObject) => {
		const type = isJsonObject(location.source) ? location.source.type : null;
		return type === "journal" || type === "conference" ? 0 : 1;
	};
	return candidates.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_LOCATIONS);
}

// OpenAlex's work for a DOI, once it names the entry's paper.
async function openalexWork(entry: JsonObject, doi: string) {
	const api = process.env.OPENALEX_API || "https://api.openalex.org";
	const url = `${api}/works?filter=doi:${encodeURIComponent(doi)}&per_page=1&select=${OPENALEX_SELECT}`;
	const answer = await fetchJson(url);
	if (!isJsonObject(answer) || !Array.isArray(answer.results)) {
		return null;
	}
	const work = answer.results.find(isJsonObject);
	if (work === undefined) {
		return null;
	}
	const authors = (Array.isArray(work.authorships) ? work.authorships : [])
		.filter(isJsonObject)
		.map((authorship) =>
			isJsonObject(authorship.author)
				? String(authorship.author.display_name)
				: "",
		);
	if (!sameWork(entry, work.title, authors)) {
		console.error(
			`versions.ts: OpenAlex's work for ${doi} names another paper than ${entry.id}`,
		);
		return null;
	}
	const locations = Array.isArray(work.locations)
		? work.locations.filter(isJsonObject)
		: [];
	return { url: url, locations: locations };
}

// The published version among a work's locations: its page, venue and PDF.
async function publishedVersion(
	entry: JsonObject,
	ownDoi: string,
	work: { url: string; locations: JsonObject[] },
): Promise<Versions> {
	for (const location of publishedLocations(work.locations, ownDoi)) {
		const landing = String(location.landing_page_url);
		// biome-ignore lint/performance/noAwaitInLoops: the first page that names the paper is the answer
		const page = await versionPage(entry, landing);
		if (page === null || page.venue === null) {
			continue;
		}
		const found: Versions = {
			camera_ready: {
				url: landing,
				venue: page.venue.slice(0, FIELD_CAPS.source),
				from: work.url,
			},
		};
		const doi = String(location.doi).replace(DOI_ADDRESS, "");
		if (found.camera_ready !== undefined && DOI_SHAPE.test(doi)) {
			found.camera_ready.doi = doi;
		}
		const pdf = [page.pdf, location.pdf_url].find(storable);
		if (pdf !== undefined) {
			found.camera_ready_pdf = pdf;
		}
		return found;
	}
	return {};
}

// One paper's versions, from Crossref, OpenAlex and the versions' own pages.
export async function findVersions(entry: JsonObject): Promise<Versions> {
	const found: Versions = {};
	const id = typeof entry.id === "string" ? entry.id : "";
	const arxivId = id.toLowerCase().startsWith("arxiv:") ? normalizeId(id) : "";
	const doi = id.startsWith("doi:") ? id.slice("doi:".length) : null;
	let openalexDoi = doi;
	if (isArxivId(arxivId)) {
		openalexDoi = ARXIV_DOI_PREFIX + arxivId;
	}
	let isPreprint = false;
	if (doi !== null) {
		const record = await crossrefRecord(doi);
		if (record?.type === "posted-content") {
			isPreprint = true;
			const preprint = recordPreprint(doi, record);
			if (entry.preprint === undefined && preprint !== null) {
				found.preprint = preprint;
			}
		} else if (record !== null && entry.camera_ready_pdf === undefined) {
			const pdf =
				crossrefPdf(record) ??
				(await versionPage(entry, `${doiBase()}/${doiPath(doi)}`))?.pdf;
			if (storable(pdf)) {
				found.camera_ready_pdf = pdf;
			}
		}
	}
	const lacksPublished =
		entry.camera_ready === undefined && entry.camera_ready_pdf === undefined;
	const wantsPublished = (isPreprint || arxivId !== "") && lacksPublished;
	const wantsPreprint =
		doi !== null && !isPreprint && entry.preprint === undefined;
	if (openalexDoi !== null && (wantsPublished || wantsPreprint)) {
		const work = await openalexWork(entry, openalexDoi);
		if (work !== null && wantsPreprint) {
			const preprint = locationsPreprint(work.locations);
			if (preprint !== null) {
				found.preprint = preprint;
			}
		}
		if (work !== null && wantsPublished) {
			Object.assign(found, await publishedVersion(entry, openalexDoi, work));
		}
	}
	const held = entry.camera_ready;
	if (
		isJsonObject(held) &&
		entry.camera_ready_pdf === undefined &&
		found.camera_ready_pdf === undefined &&
		storable(held.url)
	) {
		const pdf = (await versionPage(entry, held.url))?.pdf;
		if (storable(pdf)) {
			found.camera_ready_pdf = pdf;
		}
	}
	return found;
}

// True for a paper that may lack a version.
function wantsVersions(entry: JsonObject) {
	if (entry.type !== "paper" || typeof entry.id !== "string") {
		return false;
	}
	if (entry.camera_ready_pdf === undefined) {
		return true;
	}
	return entry.id.startsWith("doi:") && entry.preprint === undefined;
}

// True for a paper with a DOI or an arXiv id, which Crossref or OpenAlex answers for.
function isLookedUp(entry: JsonObject) {
	const id = String(entry.id).toLowerCase();
	return id.startsWith("doi:") || id.startsWith("arxiv:");
}

async function main(args: string[]) {
	const [file, flag] = args;
	if (
		file === undefined ||
		(flag !== undefined && flag !== "--all") ||
		args.length > 2
	) {
		fail(USAGE);
	}
	const read = readDigests(file, (line, problem) =>
		fail(`line ${line} of ${file} ${problem}`),
	);
	const today = jakartaToday();
	const targets: { entry: JsonObject; line: number; date: string }[] = [];
	for (const { index, digest } of read.digests) {
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) {
			continue;
		}
		if (flag === undefined && digest.date !== today) {
			continue;
		}
		for (const entry of digest.entries) {
			if (isJsonObject(entry) && wantsVersions(entry)) {
				targets.push({ entry: entry, line: index, date: String(digest.date) });
			}
		}
	}
	// Newest first, so the budget runs out on the oldest.
	targets.sort((a, b) => b.date.localeCompare(a.date));
	const budget = Number(process.env.VERSIONS_BUDGET_MS || BUDGET_MS);
	const started = Date.now();
	const changed = new Set<number>();
	let filled = 0;
	let checked = 0;
	for (const target of targets) {
		if (checked > 0 && isLookedUp(target.entry)) {
			// biome-ignore lint/performance/noAwaitInLoops: one paper at a time, paced
			await sleep(PAUSE_MS);
		}
		if (Date.now() - started >= budget) {
			break;
		}
		checked += 1;
		const versions = await findVersions(target.entry);
		const updated: JsonObject = { ...target.entry };
		for (const field of FIELDS) {
			if (versions[field] !== undefined && updated[field] === undefined) {
				updated[field] = versions[field];
			}
		}
		const before = new Set(entryProblems(target.entry, "check"));
		const refused = entryProblems(updated, "check").filter(
			(problem) => !before.has(problem),
		);
		if (refused.length > 0) {
			console.error(
				`versions.ts: ${target.entry.id} gets no versions: ${refused.join("; ")}`,
			);
			continue;
		}
		const added = FIELDS.filter(
			(field) =>
				updated[field] !== undefined && target.entry[field] === undefined,
		);
		if (added.length === 0) {
			continue;
		}
		Object.assign(target.entry, updated);
		changed.add(target.line);
		filled += 1;
		console.log(`${target.entry.id} ${added.join(", ")}`);
	}
	if (changed.size > 0) {
		writeChangedLines(file, read, changed, (path, code) =>
			fail(`${path} not written: ${code ?? "unknown error"}`),
		);
	}
	if (checked < targets.length) {
		console.log(
			`versions: stopped after ${Math.round(budget / 1000)} s, ${targets.length - checked} papers wait for the next run`,
		);
	}
	console.log(`versions: ${filled} of ${targets.length} papers`);
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
