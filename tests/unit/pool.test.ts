import assert from "node:assert/strict";
import { test } from "vitest";
import {
	addListedToPool,
	outputText,
	type Pool,
	type PoolRecord,
	putInPool,
} from "../../scripts/scout/plan/pool.ts";
import { normaliseTitle } from "../../scripts/scout/plan/title-match.ts";

const DAY = "2026-10-12";
const TITLE = "Privacy of a language model";

function record(fields: Partial<PoolRecord>): PoolRecord {
	return {
		id: "2610.00001",
		title: TITLE,
		abstract: "We report what we measured.",
		authors: ["Yann LeCun"],
		published: "2026-10-05",
		note: null,
		topics: [1],
		firstSeen: DAY,
		...fields,
	};
}

test("A paper found again under a topic it has keeps that topic once", () => {
	const pool: Pool = {};
	putInPool(pool, record({ topics: [1, 2] }));
	putInPool(pool, record({ topics: [2, 3] }));
	assert.deepEqual(pool["2610.00001"]?.topics, [1, 2, 3]);
});

test("A paper on a conference list keeps the acceptance note arXiv gave it, and takes the conference's when it has none", () => {
	const list = {
		venue: "ICML",
		url: "https://example.org/2026/papers",
		published: null,
		titles: [],
		copyKept: null,
		problem: null,
		matching: [[TITLE]],
	};
	const lookups = {
		[normaliseTitle(TITLE)]: {
			id: "2610.00001",
			arxivDate: "2026-10-05",
			checked: DAY,
			abstract: "We report what we measured.",
		},
	};
	for (const [note, kept] of [
		["Accepted at NeurIPS 2026", "Accepted at NeurIPS 2026"],
		[null, "ICML 2026"],
	] as const) {
		const pool: Pool = { "2610.00001": record({ note: note }) };
		addListedToPool(pool, [list], lookups, [], new Set(), DAY);
		assert.equal(pool["2610.00001"]?.note, kept);
	}
});

test("A listed paper that today's search also found counts once among the papers left out", () => {
	const found = record({ listed: "ICML" });
	const other = record({ id: "2610.00002" });
	const text = outputText(
		[
			{
				topic: 1,
				found: 45,
				alreadyIn: 0,
				today: new Set([found.id, other.id]),
				candidates: [found, other],
				earlier: 0,
				listed: 1,
				huggingFace: 0,
				notSearched: null,
			},
		],
		[],
	);
	assert.match(
		text,
		/^topic 1 \(45 found, 1 from conference lists, 43 left out\):\n/,
	);
});
