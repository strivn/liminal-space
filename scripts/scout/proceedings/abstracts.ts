// Add abstracts to DOI papers
import { setTimeout as sleep } from "node:timers/promises";
import { decodeHTMLAttribute } from "entities";
import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import { cleanText } from "../../../shared/clean-text.ts";
import { FIELD_CAPS } from "../../../shared/entry-checks.ts";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import { cutAtWord } from "../../../shared/text.ts";
import { readDigests, writeChangedLines } from "../../digests/digests-file.ts";
import { type Fail, failer } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { attribute, stripTags, tagsNamed } from "../../lib/html.ts";
import { request } from "../../lib/http.ts";
import {
	daysBefore,
	jakartaToday,
	runDateProblem,
	takeDateOption,
} from "../../lib/run-date.ts";
import {
	arxivRequest,
	OAI,
	oaiError,
	parseOaiRecord,
	whatHappened,
} from "../arxiv/api.ts";
import { isUsableDescription } from "../usable-description.ts";
import { semanticScholarAbstract } from "./semantic-scholar.ts";

const fail: Fail = failer("abstracts.ts");

const USAGE =
	"usage: node scripts/scout/proceedings/abstracts.ts <digests file> [--date YYYY-MM-DD]";
// Key allows one per second
const PAUSE_MS = Number(
	process.env.SEMANTIC_SCHOLAR_PAUSE_MS || CONSTANTS.burstDelayMs,
);
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const PUBLISHER_KEYS = ["dc.description", "description"];
const MIN_ABSTRACT_WORDS = 50;
const ARXIV_ADDRESS =
	/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?$/i;

function lacksAbstract(entry: unknown): entry is JsonObject {
	return (
		isJsonObject(entry) &&
		entry.type === "paper" &&
		typeof entry.id === "string" &&
		entry.id.startsWith("doi:") &&
		(typeof entry.abstract !== "string" || entry.abstract === "")
	);
}

const ABSTRACT_DAYS = 7;
type AbstractSource = "publisher" | "arXiv" | "Semantic Scholar";

function metaText(html: string, key: string): string | null {
	const end = html.search(/<\/head\b|<body\b/i);
	let head = html;
	if (end !== -1) {
		head = html.slice(0, end);
	}
	for (const tag of tagsNamed(head, ["meta"])) {
		const name =
			attribute(tag.text, "name") || attribute(tag.text, "property") || "";
		if (name.toLowerCase() === key) {
			return attribute(tag.text, "content");
		}
	}
	return null;
}

function publisherAbstract(html: string): string | null {
	for (const key of PUBLISHER_KEYS) {
		const content = metaText(html, key);
		if (content === null) {
			continue;
		}
		const text = cleanText(
			stripTags(decodeHTMLAttribute(content), " "),
			"markup",
		);
		const words = text.split(" ").length;
		if (isUsableDescription(text) && words >= MIN_ABSTRACT_WORDS) {
			return cutAtWord(text, FIELD_CAPS.abstract);
		}
	}
	return null;
}

async function fromPublisher(entry: JsonObject): Promise<string | null> {
	if (typeof entry.url !== "string") {
		return null;
	}
	const answer = await request(entry.url, { maxBytes: MAX_PAGE_BYTES });
	if ("problem" in answer) {
		console.error(
			`abstracts.ts: publisher page ${answer.problem}: ${entry.id}`,
		);
		return null;
	}
	if (!answer.ok) {
		console.error(
			`abstracts.ts: publisher page answered HTTP ${answer.status}: ${entry.id}`,
		);
		return null;
	}
	return publisherAbstract(answer.text());
}

function arxivIdOf(entry: JsonObject): string | null {
	const preprint = entry.preprint;
	if (
		!isJsonObject(preprint) ||
		preprint.server !== "arXiv" ||
		typeof preprint.url !== "string"
	) {
		return null;
	}
	const id = normalizeId(ARXIV_ADDRESS.exec(preprint.url)?.[1] ?? "");
	if (!isArxivId(id)) {
		return null;
	}
	return id;
}

async function fromPreprint(entry: JsonObject): Promise<string | null> {
	const id = arxivIdOf(entry);
	if (id === null) {
		return null;
	}
	const answer = await arxivRequest(
		`${OAI}?verb=GetRecord&metadataPrefix=arXiv&identifier=oai:arXiv.org:${id}`,
	);
	if (answer.problem !== undefined || !answer.ok) {
		console.error(
			`abstracts.ts: arXiv ${whatHappened(answer, "an OAI-PMH record")}: ${entry.id}`,
		);
		return null;
	}
	const error = oaiError(answer.body);
	if (error !== null || !answer.body.includes("<record>")) {
		console.error(`abstracts.ts: arXiv has no record of ${id}: ${entry.id}`);
		return null;
	}
	const abstract = cleanText(
		parseOaiRecord(answer.body, "", id).abstract ?? "",
		"plain",
	);
	if (abstract === "") {
		return null;
	}
	return abstract;
}

let askedSemanticScholar = false;

async function fromSemanticScholar(entry: JsonObject): Promise<string | null> {
	const id = String(entry.id);
	const key = process.env.SEMANTIC_SCHOLAR_API_KEY;
	if (!key) {
		console.error(
			`abstracts.ts: SEMANTIC_SCHOLAR_API_KEY is not set; no abstract asked for ${id}`,
		);
		process.exitCode = 1;
		return null;
	}
	if (askedSemanticScholar) {
		await sleep(PAUSE_MS);
	}
	askedSemanticScholar = true;
	const answer = await semanticScholarAbstract(id.slice("doi:".length), key);
	if ("abstract" in answer) {
		return answer.abstract;
	}
	if ("problem" in answer) {
		console.error(`abstracts.ts: Semantic Scholar ${answer.problem}: ${id}`);
		process.exitCode = 1;
	} else if (answer.missing === "not found") {
		console.error(`abstracts.ts: Semantic Scholar doesn't know ${id}`);
	} else {
		console.error(`abstracts.ts: Semantic Scholar has no abstract for ${id}`);
	}
	return null;
}

async function abstractFor(
	entry: JsonObject,
): Promise<{ abstract: string; source: AbstractSource } | null> {
	const publisher = await fromPublisher(entry);
	if (publisher !== null) {
		return { abstract: publisher, source: "publisher" };
	}
	const preprint = await fromPreprint(entry);
	if (preprint !== null) {
		return { abstract: preprint, source: "arXiv" };
	}
	const semanticScholar = await fromSemanticScholar(entry);
	if (semanticScholar !== null) {
		return { abstract: semanticScholar, source: "Semantic Scholar" };
	}
	return null;
}

async function main(args: string[]) {
	const parsed = takeDateOption(args);
	const file = parsed?.rest[0];
	if (parsed === null || file === undefined || parsed.rest.length !== 1) {
		fail(USAGE);
	}
	const today = jakartaToday();
	let day = today;
	if (parsed.date !== null) {
		const problem = runDateProblem(parsed.date, today);
		if (problem !== null) {
			fail(problem);
		}
		day = parsed.date;
	}
	const first = daysBefore(day, ABSTRACT_DAYS - 1);

	const read = readDigests(file, (line, problem) =>
		fail(`line ${line} of ${file} ${problem}`),
	);
	const wanted: { index: number; entry: JsonObject }[] = [];
	for (const { index, digest } of read.digests) {
		if (
			!isJsonObject(digest) ||
			typeof digest.date !== "string" ||
			digest.date < first ||
			digest.date > day
		) {
			continue;
		}
		for (const entry of Array.isArray(digest.entries) ? digest.entries : []) {
			if (lacksAbstract(entry)) {
				wanted.push({ index: index, entry: entry });
			}
		}
	}
	if (wanted.length === 0) {
		console.log(
			`no DOI paper of the last ${ABSTRACT_DAYS} days up to ${day} lacks an abstract`,
		);
		return;
	}

	const changed = new Set<number>();
	let added = 0;
	for (const { index, entry } of wanted) {
		// biome-ignore lint/performance/noAwaitInLoops: the sources are paced, one paper at a time
		const found = await abstractFor(entry);
		if (found !== null) {
			entry.abstract = found.abstract;
			changed.add(index);
			added += 1;
			console.log(`${found.source} gave the abstract of ${entry.id}`);
		}
	}
	if (changed.size > 0) {
		writeChangedLines(file, read, changed, (real, code) =>
			fail(`can't write ${real} (${code})`),
		);
	}
	let noun = "abstracts";
	if (added === 1) {
		noun = "abstract";
	}
	console.log(`added ${added} ${noun} to ${file}`);
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
