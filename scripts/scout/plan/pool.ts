import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import { isJsonObject } from "../../../shared/narrow.ts";
import { daysBefore } from "../../lib/run-date.ts";
import type { Paper } from "../arxiv/api.ts";
import type { Lookup, ReadList } from "../arxiv/search.ts";
import { keptId, TITLE_CHARS } from "../arxiv/search.ts";
import type { HuggingFacePaper } from "../hugging-face/hugging-face.ts";
import type { Topic } from "./interests.ts";
import { cut } from "./interests.ts";
import { readKept, writeKept } from "./kept.ts";
import { normaliseTitle, phraseMatches } from "./title-match.ts";

const NOTE_CHARS = 60;
const POOL_DAYS = 60;
const POOL_LINES = 40;
const OUTPUT_CHARS = 30000;
const DOUBTFUL_BELOW = 0.5;

export type PoolRecord = {
	id: string;
	title: string;
	abstract: string;
	authors: string[];
	published: string;
	note: string | null;
	topics: number[];
	firstSeen: string;
	listed?: string;
	huggingFace?: number;
	score?: number;
	confidence?: number;
	topicProbabilities?: Record<string, number>;
	weighted?: number;
	scoredOn?: string;
};

export type Pool = Record<string, PoolRecord>;

export function candidateLines(
	label: string,
	found: number,
	alreadyIn: number,
	unused: Paper[],
	maxLines: number,
): string[] {
	const withNote = unused.filter((paper) => hasAcceptanceHint(paper));
	const others = unused.filter((paper) => !hasAcceptanceHint(paper));
	const printed = withNote.concat(others).slice(0, maxLines);
	const leftOut = found - alreadyIn - printed.length;
	let header = `${label} (${found} found`;
	if (alreadyIn > 0) {
		header += `, ${alreadyIn} already in the digests`;
	}
	if (leftOut > 0) {
		header += `, ${leftOut} left out`;
	}
	const lines = [`${header}):`];
	for (const paper of printed) {
		lines.push(
			candidateLine({
				id: paper.id,
				title: paper.title,
				published: paper.published,
				note: venueNote(paper),
			}),
		);
	}
	if (printed.length === 0) {
		lines.push("none");
	}
	return lines;
}

export function addToPool(
	pool: Pool,
	papers: Paper[],
	topic: number,
	day: string,
): void {
	for (const paper of papers) {
		const id = normalizeId(paper.id);
		const known = pool[id];
		let topics = [topic];
		let firstSeen = day;
		if (known !== undefined) {
			topics = known.topics;
			if (!topics.includes(topic)) {
				topics = topics.concat([topic]);
			}
			if (known.firstSeen < day) {
				firstSeen = known.firstSeen;
			}
		}
		pool[id] = Object.assign({}, known, {
			id: id,
			title: paper.title,
			abstract: paper.abstract || "",
			authors: paper.authors,
			published: paper.published,
			note: venueNote(paper),
			topics: topics,
			firstSeen: firstSeen,
		});
	}
}

export function prunePool(
	pool: Pool,
	inDigests: Set<string>,
	day: string,
): void {
	const oldest = daysBefore(day, POOL_DAYS);
	for (const record of Object.values(pool)) {
		if (record.firstSeen < oldest || inDigests.has(record.id)) {
			delete pool[record.id];
		}
	}
}

export function keepScores(
	pool: Pool,
	inDigests: Set<string>,
	kept: Record<string, unknown>,
): void {
	for (const record of Object.values(pool)) {
		if (inDigests.has(record.id) && typeof record.weighted === "number") {
			kept[record.id] = record.weighted;
		}
	}
}

export const POOL_FIELD_CHARS = 10000;

export function isPoolRecord(id: string, value: unknown): value is PoolRecord {
	if (!isJsonObject(value) || value.id !== id) {
		return false;
	}
	if (!isArxivId(id) && !id.startsWith("doi:") && !id.startsWith("url:")) {
		return false;
	}
	const text = (field: unknown) =>
		typeof field === "string" && field.length <= POOL_FIELD_CHARS;
	const number = (field: unknown) => typeof field === "number";
	const optional = (field: unknown, check: (field: unknown) => boolean) =>
		field === undefined || check(field);
	const list = (field: unknown, check: (item: unknown) => boolean) =>
		Array.isArray(field) && field.every(check);
	return (
		text(value.title) &&
		text(value.published) &&
		text(value.firstSeen) &&
		optional(value.abstract, text) &&
		(value.note === null || text(value.note)) &&
		optional(value.authors, (field) => list(field, text)) &&
		list(value.topics, number) &&
		optional(value.listed, (field) => typeof field === "string") &&
		optional(value.scoredOn, (field) => typeof field === "string") &&
		optional(value.huggingFace, number) &&
		optional(value.score, number) &&
		optional(value.confidence, number) &&
		optional(value.weighted, number) &&
		optional(
			value.topicProbabilities,
			(field) => isJsonObject(field) && Object.values(field).every(number),
		)
	);
}

function poolOf(kept: Record<string, unknown>): Pool {
	const pool: Pool = {};
	let dropped = 0;
	for (const [id, value] of Object.entries(kept)) {
		if (isPoolRecord(id, value)) {
			pool[id] = value;
		} else {
			dropped += 1;
		}
	}
	if (dropped > 0) {
		console.error(`pool.json: ${dropped} records of the wrong shape dropped`);
	}
	return pool;
}

export function readPool(): Pool {
	return poolOf(readKept("pool.json"));
}
export function writePool(pool: Pool): boolean {
	return writeKept("pool.json", pool);
}

export type TopicResult = {
	topic: number;
	found: number;
	alreadyIn: number;
	today: Set<string>;
	candidates: PoolRecord[];
	earlier: number;
	listed: number;
	huggingFace: number;
	notSearched: string | null;
};

export function topicsOf(names: string[], topics: Topic[]): number[] {
	return topics
		.filter((topic) =>
			names.some((name) =>
				topic.phrases.some((phrase) => phraseMatches(phrase, name)),
			),
		)
		.map((topic) => topic.topic);
}

export function addListedToPool(
	pool: Pool,
	lists: ReadList[],
	lookups: Record<string, Lookup>,
	topics: Topic[],
	inDigests: Set<string>,
	day: string,
): void {
	for (const list of lists) {
		let note = list.venue;
		const year = list.url.match(/20\d\d/);
		if (year !== null) {
			note = `${list.venue} ${year[0]}`;
		}
		for (const names of list.matching) {
			const found = keptId(names, lookups);
			if (found === null || inDigests.has(found.id)) {
				continue;
			}
			const kept = lookups[normaliseTitle(found.name)];
			if (kept === undefined || kept.abstract === undefined) {
				continue;
			}
			const known = pool[found.id];
			let paperTopics = topicsOf(names, topics);
			let firstSeen = day;
			let paperNote = note;
			if (known !== undefined) {
				paperTopics = known.topics.concat(
					paperTopics.filter((topic) => !known.topics.includes(topic)),
				);
				if (known.firstSeen < day) {
					firstSeen = known.firstSeen;
				}
				if (known.note !== null) {
					paperNote = known.note;
				}
			}
			pool[found.id] = Object.assign({}, known, {
				id: found.id,
				title: kept.title || found.name,
				abstract: kept.abstract,
				authors: kept.authors || [],
				published: found.arxivDate,
				note: paperNote,
				topics: paperTopics,
				firstSeen: firstSeen,
				listed: list.venue,
			});
		}
	}
}

export function addHuggingFaceToPool(
	pool: Pool,
	papers: HuggingFacePaper[],
	inDigests: Set<string>,
	day: string,
): void {
	for (const paper of papers) {
		if (inDigests.has(paper.id)) {
			continue;
		}
		const known = pool[paper.id];
		if (known !== undefined) {
			known.huggingFace = paper.upvotes;
			continue;
		}
		pool[paper.id] = {
			id: paper.id,
			title: paper.title,
			abstract: paper.abstract,
			authors: paper.authors,
			published: paper.published,
			note: null,
			topics: [],
			firstSeen: day,
			huggingFace: paper.upvotes,
		};
	}
}

export function jevTopic(
	probabilities: Record<string, number> | undefined,
): number | null {
	let best: string | null = null;
	let highest = -1;
	for (const [key, probability] of Object.entries(probabilities || {})) {
		if (probability > highest) {
			best = key;
			highest = probability;
		}
	}
	if (best === null || !/^t\d+$/.test(best)) {
		return null;
	}
	return Number(best.slice(1));
}

function candidateLine(record: {
	id: string;
	title: string;
	published: string;
	note: string | null;
	huggingFace?: number;
	confidence?: number;
}): string {
	let id = record.id;
	if (!id.startsWith("doi:") && !id.startsWith("url:")) {
		id = normalizeId(id);
	}
	let line = `${record.published} ${id} ${cut(record.title, TITLE_CHARS)}`;
	if (record.note !== null) {
		line += ` | ${cut(record.note, NOTE_CHARS)}`;
	} else if (record.huggingFace !== undefined) {
		line += ` | Hugging Face, ${record.huggingFace} upvotes`;
	}
	if (record.confidence !== undefined && record.confidence < DOUBTFUL_BELOW) {
		line += " ?";
	}
	return line;
}

function topicLines(result: TopicResult, maxLines: number): string[] {
	const label = `topic ${result.topic}`;
	const printed = result.candidates.slice(0, maxLines);
	const parts = [];
	if (result.notSearched !== null) {
		const earlierParts = [];
		if (result.earlier > 0) {
			earlierParts.push(`${result.earlier} from earlier searches`);
		}
		if (result.listed > 0) {
			earlierParts.push(`${result.listed} from conference lists`);
		}
		if (result.huggingFace > 0) {
			earlierParts.push(`${result.huggingFace} from Hugging Face`);
		}
		const notPrinted =
			result.earlier + result.listed + result.huggingFace - printed.length;
		if (notPrinted > 0) {
			earlierParts.push(`${notPrinted} left out`);
		}
		let header = `${label} (not searched today: ${result.notSearched}`;
		if (earlierParts.length > 0) {
			header += `; ${earlierParts.join(", ")}`;
		}
		parts.push(`${header}):`);
	} else {
		let header = `${label} (${result.found} found`;
		if (result.alreadyIn > 0) {
			header += `, ${result.alreadyIn} already in the digests`;
		}
		if (result.earlier > 0) {
			header += `, ${result.earlier} from earlier searches`;
		}
		if (result.listed > 0) {
			header += `, ${result.listed} from conference lists`;
		}
		if (result.huggingFace > 0) {
			header += `, ${result.huggingFace} from Hugging Face`;
		}
		// Count a listed paper once
		const listedOnly = result.candidates.filter(
			(record) => record.listed !== undefined && !result.today.has(record.id),
		).length;
		const leftOut =
			result.found -
			result.alreadyIn +
			result.earlier +
			listedOnly +
			result.huggingFace -
			printed.length;
		if (leftOut > 0) {
			header += `, ${leftOut} left out`;
		}
		parts.push(`${header}):`);
	}
	for (const record of printed) {
		parts.push(candidateLine(record));
	}
	if (printed.length === 0 && result.notSearched === null) {
		parts.push("none");
	}
	return parts;
}

export function outputText(results: TopicResult[], rest: string[]): string {
	let text = "";
	for (let maxLines = POOL_LINES; maxLines >= 1; maxLines -= 1) {
		const lines = results.flatMap((result) => topicLines(result, maxLines));
		text = `${lines.concat(rest).join("\n")}\n`;
		if (text.length < OUTPUT_CHARS) {
			return text;
		}
	}
	return text;
}

const SUBMISSION = /under review|submitted|submission/i;
const ACCEPTANCE_WORDS =
	/accepted|to appear|camera[- ]ready|proceedings|published in/i;
const VENUE_YEAR =
	/\b(?:NeurIPS|ICML|ICLR|ACL|EMNLP|NAACL|EACL|COLING|COLM|FAccT|AIES|PoPETs|PETS|CVPR|ICCV|ECCV|AAAI|IJCAI|KDD|CHI|CSCW|USENIX Security|USENIX|CCS|TMLR|JMLR)(?:(?: |'|’)(?:\d{4}|\d{2})|\d{4})\b/i;

export function venueNote(paper: Paper): string | null {
	if (paper.journal_ref && paper.journal_ref.trim() !== "") {
		return paper.journal_ref.trim();
	}
	const parts = [];
	for (const part of (paper.comment || "").split(/[,;]/)) {
		if (SUBMISSION.test(part)) {
			continue;
		}
		if (ACCEPTANCE_WORDS.test(part) || VENUE_YEAR.test(part)) {
			parts.push(part.trim());
		}
	}
	if (parts.length === 0) {
		return null;
	}
	return parts.join(", ");
}

export function namesListedVenue(note: string, venues: string[]): boolean {
	return venues.some((venue) => {
		// Match venue as literal text
		const name = venue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(?<![a-z])${name}(?![a-z])`, "i").test(note);
	});
}

export function hasAcceptanceHint(paper: Paper): boolean {
	return venueNote(paper) !== null;
}

export type TopicWeight = { key: string; name: string; weight: number };
export type Weights = { topics: TopicWeight[]; none: number };

export function topicWeights(markdown: string): Weights | null {
	const lines = markdown.split("\n");
	const start = lines.findIndex((text) => text.startsWith("## Topics"));
	if (start === -1) {
		return null;
	}
	const topics: TopicWeight[] = [];
	let none: number | null = null;
	for (const text of lines.slice(start + 1)) {
		if (text.startsWith("## ")) {
			break;
		}
		if (/^\d+\. /.test(text)) {
			const match = text.match(/^(\d+)\. (.+?) \(weight (\d+(?:\.\d+)?)\)/);
			if (match === null) {
				return null;
			}
			topics.push({
				key: `t${match[1]}`,
				name: String(match[2]),
				weight: Number(match[3]),
			});
		}
		const noneMatch = text.match(
			/none of these topics has weight (\d+(?:\.\d+)?)/,
		);
		if (noneMatch !== null) {
			none = Number(noneMatch[1]);
		}
	}
	if (topics.length === 0 || none === null) {
		return null;
	}
	return { topics: topics, none: none };
}
