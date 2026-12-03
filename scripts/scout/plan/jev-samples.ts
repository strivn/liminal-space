import { normalizeId } from "../../../shared/arxiv-id.ts";
import { readLines } from "../../../shared/entry-checks.ts";
import { isJsonObject } from "../../../shared/narrow.ts";
import { daysBefore } from "../../lib/run-date.ts";
import type { Pool, PoolRecord } from "./pool.ts";
import { topicWeights } from "./pool.ts";

const EACH_END = 3;
const DOUBTFUL_BELOW = 0.5;
const SEARCH_DAYS = 60;
const DOUBTFUL_LINES = 10;
const TITLE_CHARS = 90;

function byRank(a: PoolRecord, b: PoolRecord) {
	return (
		(b.weighted || 0) - (a.weighted || 0) ||
		(b.confidence || 0) - (a.confidence || 0)
	);
}

function cutTitle(title: string) {
	const characters = Array.from(title.replace(/\s+/g, " ").trim());
	if (characters.length <= TITLE_CHARS) {
		return characters.join("");
	}
	return `${characters.slice(0, TITLE_CHARS - 1).join("")}…`;
}

function sampleLine(record: PoolRecord, picked: Set<string>) {
	let confidence = "unknown";
	if (typeof record.confidence === "number") {
		confidence = record.confidence.toFixed(2);
	}
	let pick = "not picked";
	if (picked.has(record.id)) {
		pick = "picked";
	}
	return `- score ${(record.weighted || 0).toFixed(2)}, confidence ${confidence}, ${pick}: ${cutTitle(record.title)}`;
}

function topicLines(name: string, scored: PoolRecord[], picked: Set<string>) {
	if (scored.length === 0) {
		return [`#### ${name}: no scored candidate`];
	}
	const lines = [`#### ${name}: ${scored.length} scored`, ""];
	if (scored.length <= 2 * EACH_END) {
		lines.push("All, highest first:");
		for (const record of scored) {
			lines.push(sampleLine(record, picked));
		}
		return lines;
	}
	lines.push("Highest:");
	for (const record of scored.slice(0, EACH_END)) {
		lines.push(sampleLine(record, picked));
	}
	lines.push("Lowest:");
	for (const record of scored.slice(-EACH_END)) {
		lines.push(sampleLine(record, picked));
	}
	const doubtful = scored
		.slice(EACH_END, -EACH_END)
		.filter(
			(record) =>
				typeof record.confidence === "number" &&
				record.confidence < DOUBTFUL_BELOW,
		);
	if (doubtful.length > 0) {
		lines.push(`Doubtful, confidence below ${DOUBTFUL_BELOW}:`);
		for (const record of doubtful.slice(0, DOUBTFUL_LINES)) {
			lines.push(sampleLine(record, picked));
		}
		if (doubtful.length > DOUBTFUL_LINES) {
			lines.push(`- and ${doubtful.length - DOUBTFUL_LINES} more`);
		}
	}
	return lines;
}

export function samplesPart(
	pool: Pool,
	interests: string,
	picked: Set<string>,
	today: string,
): string {
	const lines = ["### Jev samples", ""];
	const records = Object.values(pool);
	const unscored = records.filter((record) => record.weighted === undefined);
	const scoredToday = records.some((record) => record.scoredOn === today);
	const weights = topicWeights(interests);
	if (records.length === 0) {
		lines.push("The candidate pool is empty, so there are no samples.");
	} else if (unscored.length > 0 && !scoredToday) {
		let candidates = `${unscored.length} unscored candidates`;
		if (unscored.length === 1) {
			candidates = "1 unscored candidate";
		}
		lines.push(
			`Scoring failed: Jev scored none of the ${candidates} today, so there are no samples.`,
		);
	} else if (weights === null) {
		lines.push(
			"interests.md gives no weight to every topic, so there are no samples.",
		);
	} else {
		for (const topic of weights.topics) {
			// Topic keys look like t3
			const number = Number(topic.key.slice(1));
			const oldest = daysBefore(today, SEARCH_DAYS);
			const scored = records
				.filter(
					(record) =>
						record.weighted !== undefined &&
						record.topics.includes(number) &&
						record.published <= today &&
						(record.published >= oldest || record.listed !== undefined),
				)
				.sort(byRank);
			lines.push(...topicLines(topic.name, scored, picked), "");
		}
	}
	return `${lines.join("\n").trimEnd()}\n`;
}

export function todaysPicks(digests: string, today: string): Set<string> {
	const picked = new Set<string>();
	for (const line of readLines(digests)) {
		const digest = line.digest;
		if (!isJsonObject(digest) || digest.date !== today) {
			continue;
		}
		if (!Array.isArray(digest.entries)) {
			continue;
		}
		for (const entry of digest.entries) {
			if (!isJsonObject(entry) || typeof entry.id !== "string") {
				continue;
			}
			if (entry.id.startsWith("doi:") || entry.id.startsWith("url:")) {
				picked.add(entry.id);
			} else {
				picked.add(normalizeId(entry.id));
			}
		}
	}
	return picked;
}
