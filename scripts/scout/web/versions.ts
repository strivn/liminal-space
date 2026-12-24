// Find published and preprint versions
import { setTimeout as sleep } from "node:timers/promises";
import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import {
	entryProblems,
	FIELD_CAPS,
	isHttpsUrl,
} from "../../../shared/entry-checks.ts";
import { isLocalHost } from "../../../shared/local-address.ts";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import { isRelayPdfUrl } from "../../../shared/pdf-relay.ts";
import { readDigests, writeChangedLines } from "../../digests/digests-file.ts";
import { type Fail, failer } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { request } from "../../lib/http.ts";
import { jakartaToday } from "../../lib/run-date.ts";
import { normaliseTitle, titlesMatch } from "../plan/title-match.ts";
import {
	citationUrl,
	crossrefApi,
	doiBase,
	doiPath,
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
const BUDGET_MS = 30 * 60_000;
const MAX_ANSWER_BYTES = 5 * 1024 * 1024;
const MAX_LOCATIONS = 4;
const OPENALEX_SELECT = "title,doi,locations,authorships";
const OPENALEX_BATCH = 50;
// Room for duplicate records
const OPENALEX_PER_PAGE = 100;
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

type Preprint = {
	server: string;
	url: string;
	pdf?: string;
	doi?: string;
};

type Versions = {
	camera_ready?: { url: string; venue: string; from: string; doi?: string };
	camera_ready_pdf?: string;
	preprint?: Preprint;
};

type VersionPage = {
	title: string | null;
	authors: string[];
	pdf: string | null;
	venue: string | null;
};

function storable(url: unknown): url is string {
	if (!isHttpsUrl(url) || url.length > FIELD_CAPS.url) {
		return false;
	}
	const host = URL.parse(url)?.hostname;
	return host !== undefined && !isLocalHost(host);
}

function nameWords(name: string) {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.split(/[^\p{L}]+/u)
		.filter((word) => word !== "");
}

function surnameOf(name: string) {
	return nameWords(name.split(",")[0] ?? "").at(-1);
}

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

function pageAddress(url: string) {
	const base = process.env.VERSIONS_BASE;
	if (!base) {
		return url;
	}
	const address = new URL(url);
	return new URL(address.pathname + address.search, base).href;
}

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

export function readPage(html: string, pageUrl: string): VersionPage {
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
		pdf: pdf === null ? null : citationUrl(pdf, pageUrl),
		venue: firstMeta(tags, [
			"citation_journal_title",
			"bepress_citation_journal_title",
			"citation_conference_title",
			"citation_conference",
		]),
	};
}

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

async function crossrefRecord(path: string) {
	const answer = await fetchJson(`${crossrefApi()}/works/${path}`);
	if (!isJsonObject(answer) || !isJsonObject(answer.message)) {
		return null;
	}
	return answer.message;
}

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

function withDoi(preprint: Preprint, doi: string | undefined): Preprint {
	if (doi === undefined || !DOI_SHAPE.test(doi)) {
		return preprint;
	}
	return { ...preprint, doi: doi };
}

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

function addressesOf(location: JsonObject) {
	return [location.landing_page_url, location.pdf_url, location.doi]
		.filter((value) => typeof value === "string")
		.map((value) => value.replace(DOI_ADDRESS, "https://doi.org/"));
}

function locationDoi(location: JsonObject) {
	const doi = String(location.doi).replace(DOI_ADDRESS, "");
	return DOI_SHAPE.test(doi) ? doi : undefined;
}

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

// Journals and conferences before repositories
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

function openalexApi() {
	return process.env.OPENALEX_API || "https://api.openalex.org";
}

function openalexUrl(filter: string, perPage: number) {
	return `${openalexApi()}/works?filter=doi:${filter}&per_page=${perPage}&select=${OPENALEX_SELECT}`;
}

// DOIs a record answers to
function doisOf(work: JsonObject) {
	const locations = Array.isArray(work.locations)
		? work.locations.filter(isJsonObject)
		: [];
	const dois: string[] = [];
	for (const address of locations.flatMap(addressesOf)) {
		if (DOI_ADDRESS.test(address)) {
			dois.push(address.replace(DOI_ADDRESS, ""));
		}
		const arxivId = (address.match(ARXIV_ADDRESS) ??
			address.match(ARXIV_DOI))?.[1];
		if (arxivId !== undefined) {
			dois.push(ARXIV_DOI_PREFIX + arxivId);
		}
	}
	return dois.map((doi) => doi.toLowerCase());
}

// The record with that DOI first
function workFor(doi: string, works: JsonObject[]) {
	const asked = doi.toLowerCase();
	return (
		works.find(
			(work) =>
				String(work.doi).replace(DOI_ADDRESS, "").toLowerCase() === asked,
		) ?? works.find((work) => doisOf(work).includes(asked))
	);
}

// Separators would split the filter
function askableDoi(doi: string | null) {
	return doi === null || /[,|]/.test(doi) ? null : doi;
}

function openalexDoi(entry: JsonObject) {
	const id = typeof entry.id === "string" ? entry.id : "";
	if (id.startsWith("doi:")) {
		return askableDoi(id.slice("doi:".length));
	}
	const arxivId = id.toLowerCase().startsWith("arxiv:") ? normalizeId(id) : "";
	return isArxivId(arxivId) ? askableDoi(ARXIV_DOI_PREFIX + arxivId) : null;
}

// Asks in batches, remembers answers
function openalexLookup(upcoming: string[]) {
	const answered = new Map<string, JsonObject | undefined>();
	async function ask(doi: string) {
		const batch = [...new Set([doi, ...upcoming])]
			.filter((each) => !answered.has(each))
			.slice(0, OPENALEX_BATCH);
		const filter = batch.map((each) => encodeURIComponent(each)).join("|");
		const answer = await fetchJson(openalexUrl(filter, OPENALEX_PER_PAGE));
		const results =
			isJsonObject(answer) && Array.isArray(answer.results)
				? answer.results.filter(isJsonObject)
				: [];
		for (const each of batch) {
			answered.set(each, workFor(each, results));
		}
	}
	return {
		answered: answered,
		async work(doi: string) {
			if (!answered.has(doi)) {
				await ask(doi);
			}
			return answered.get(doi);
		},
	};
}

type Openalex = ReturnType<typeof openalexLookup>;

async function openalexWork(
	entry: JsonObject,
	doi: string,
	openalex: Openalex,
) {
	const work = await openalex.work(doi);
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
	// Names this paper's record alone
	return {
		url: openalexUrl(encodeURIComponent(doi), 1),
		locations: locations,
	};
}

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

const namedHosts = new Set<string>();

async function nameDownloadHost(pdf: string) {
	const host = URL.parse(pdf)?.hostname;
	if (host === undefined || isRelayPdfUrl(pdf) || namedHosts.has(host)) {
		return;
	}
	const answer = await request(pageAddress(pdf), {
		method: "HEAD",
		timeoutMs: Number(process.env.VERSIONS_TIMEOUT_MS || PAGE_TIMEOUT_MS),
	});
	if ("problem" in answer || !answer.ok) {
		return;
	}
	const disposition = answer.headers.get("content-disposition") ?? "";
	const type = answer.headers.get("content-type")?.split(";")[0]?.trim();
	const isDownload = /^\s*attachment/i.test(disposition);
	if (
		isDownload ||
		(type !== undefined && type.toLowerCase() !== "application/pdf")
	) {
		namedHosts.add(host);
		console.log(
			`versions: ${host} sends its PDFs as a download or not as application/pdf (${isDownload ? "content-disposition: attachment" : `content-type: ${type}`}); add it to PDF_RELAY_HOSTS to open them in the page`,
		);
	}
}

export async function findVersions(
	entry: JsonObject,
	openalex: Openalex = openalexLookup([]),
): Promise<Versions> {
	const found = await versionsOf(entry, openalex);
	if (found.camera_ready_pdf !== undefined) {
		await nameDownloadHost(found.camera_ready_pdf);
	}
	return found;
}

async function versionsOf(
	entry: JsonObject,
	openalex: Openalex,
): Promise<Versions> {
	const found: Versions = {};
	const id = typeof entry.id === "string" ? entry.id : "";
	const arxivId = id.toLowerCase().startsWith("arxiv:") ? normalizeId(id) : "";
	const doi = id.startsWith("doi:") ? id.slice("doi:".length) : null;
	const ownDoi = openalexDoi(entry);
	let isPreprint = false;
	if (doi !== null) {
		const path = doiPath(doi);
		const record = path === null ? null : await crossrefRecord(path);
		if (record?.type === "posted-content") {
			isPreprint = true;
			const preprint = recordPreprint(doi, record);
			if (entry.preprint === undefined && preprint !== null) {
				found.preprint = preprint;
			}
		} else if (
			path !== null &&
			record !== null &&
			entry.camera_ready_pdf === undefined
		) {
			const pdf =
				crossrefPdf(record) ??
				(await versionPage(entry, `${doiBase()}/${path}`))?.pdf;
			if (storable(pdf)) {
				found.camera_ready_pdf = pdf;
			}
		}
	}
	const wantsPublished =
		(isPreprint || arxivId !== "") && lacksPublished(entry);
	const wantsPreprint =
		doi !== null && !isPreprint && entry.preprint === undefined;
	if (ownDoi !== null && (wantsPublished || wantsPreprint)) {
		const work = await openalexWork(entry, ownDoi, openalex);
		if (work !== null && wantsPreprint) {
			const preprint = locationsPreprint(work.locations);
			if (preprint !== null) {
				found.preprint = preprint;
			}
		}
		if (work !== null && wantsPublished) {
			Object.assign(found, await publishedVersion(entry, ownDoi, work));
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

function wantsVersions(entry: JsonObject) {
	if (entry.type !== "paper" || typeof entry.id !== "string") {
		return false;
	}
	if (entry.camera_ready_pdf === undefined) {
		return true;
	}
	return entry.id.startsWith("doi:") && entry.preprint === undefined;
}

function lacksPublished(entry: JsonObject) {
	return (
		entry.camera_ready === undefined && entry.camera_ready_pdf === undefined
	);
}

// Worth asking about ahead
function mayWantOpenalex(entry: JsonObject) {
	const id = String(entry.id);
	if (!id.startsWith("doi:")) {
		return lacksPublished(entry);
	}
	const { preprint } = entry;
	if (preprint === undefined) {
		return true;
	}
	const isItselfPreprint =
		isJsonObject(preprint) && `doi:${preprint.doi}` === id;
	return isItselfPreprint && lacksPublished(entry);
}

// Whether a lookup sends requests
function asksAgain(entry: JsonObject, openalex: Openalex) {
	const id = String(entry.id).toLowerCase();
	if (id.startsWith("doi:")) {
		return true;
	}
	if (!id.startsWith("arxiv:")) {
		return false;
	}
	const doi = openalexDoi(entry);
	if (entry.camera_ready !== undefined || doi === null) {
		return true;
	}
	if (!openalex.answered.has(doi)) {
		return true;
	}
	const locations = openalex.answered.get(doi)?.locations;
	return (
		Array.isArray(locations) &&
		publishedLocations(locations.filter(isJsonObject), doi).length > 0
	);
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
	// Budget runs out on oldest
	targets.sort((a, b) => b.date.localeCompare(a.date));
	const budget = Number(process.env.VERSIONS_BUDGET_MS || BUDGET_MS);
	const started = Date.now();
	const changed = new Set<number>();
	let filled = 0;
	let checked = 0;
	const openalex = openalexLookup(
		targets
			.filter((target) => mayWantOpenalex(target.entry))
			.map((target) => openalexDoi(target.entry))
			.filter((doi) => doi !== null),
	);
	for (const target of targets) {
		if (checked > 0 && asksAgain(target.entry, openalex)) {
			// biome-ignore lint/performance/noAwaitInLoops: one paper at a time, paced
			await sleep(PAUSE_MS);
		}
		if (Date.now() - started >= budget) {
			break;
		}
		checked += 1;
		const versions = await findVersions(target.entry, openalex);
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
