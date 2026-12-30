import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test } from "vitest";
import { digestText, entriesOfLine } from "../support/entries.ts";
import { closeServers, serve, serveUnlisted } from "../support/local-server.ts";
import {
	type Ran,
	removeTempFolders,
	runScript,
	runScriptProcess,
	scriptPath,
	tempFolder,
} from "../support/run-script.ts";

const ABSTRACTS = scriptPath("scout/proceedings/abstracts.ts");
const TODAY = "2026-11-20";
const KEY = "s2-test-key-7f3a";
const ABSTRACT = "We measured how resistance exercise changes lean mass loss.";

afterEach(closeServers);
afterAll(removeTempFolders);

function paper(id: string, extra: Record<string, unknown> = {}) {
	return {
		id: id,
		type: "paper",
		title: `Paper ${id}`,
		authors: ["Ada Example"],
		published: "2026-11-18",
		source: "Journal of Fixtures",
		// Refused address, no real fetch
		url: `http://127.0.0.1:9/${id.slice("doi:".length)}`,
		...extra,
	};
}

function fixture(name: string): string {
	return readFileSync(
		new URL(`../fixtures/abstracts/${name}`, import.meta.url),
		"utf8",
	);
}

async function publisherSite(pages: Record<string, string>) {
	const asked: string[] = [];
	const base = await serve((incoming, out) => {
		asked.push(incoming.url as string);
		const page = pages[incoming.url as string];
		if (page === undefined) {
			out.writeHead(404);
			out.end("not found");
			return;
		}
		out.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		out.end(page);
	});
	return { base: base, asked: asked };
}

async function arxivSite(records: Record<string, string>) {
	const asked: string[] = [];
	const base = await serve((incoming, out) => {
		const url = new URL(incoming.url as string, "http://stand-in");
		const id = (url.searchParams.get("identifier") || "").replace(
			"oai:arXiv.org:",
			"",
		);
		asked.push(id);
		const record = records[id];
		out.writeHead(record === undefined ? 404 : 200, {
			"content-type": "text/xml",
		});
		out.end(record ?? "");
	});
	return { base: `${base}/oai`, asked: asked };
}

type Asked = { path: string; key: string | undefined };

async function semanticScholar(
	answers: Record<string, { status?: number; body: unknown; busy?: number }>,
) {
	const asked: Asked[] = [];
	const base = await serve((incoming: IncomingMessage, out) => {
		const url = new URL(incoming.url as string, "http://stand-in");
		const key = incoming.headers["x-api-key"];
		asked.push({ path: url.pathname + url.search, key: key as string });
		const doi = decodeURIComponent(url.pathname.replace(/^\/paper\/DOI:/, ""));
		const answer = answers[doi] || {
			status: 404,
			body: { error: "Paper not found" },
		};
		if (answer.busy) {
			answer.busy -= 1;
			out.writeHead(429, { "content-type": "application/json" });
			out.end(JSON.stringify({ message: "Too Many Requests" }));
			return;
		}
		out.writeHead(answer.status || 200, { "content-type": "application/json" });
		out.end(JSON.stringify(answer.body));
	});
	return { base: base, asked: asked };
}

async function fill(
	lines: string[],
	base: string,
	key: string = KEY,
	env: Record<string, string> = {},
	start: typeof runScript = runScript,
): Promise<Ran & { after: string[] }> {
	const file = join(tempFolder("liminal-unit-abstracts-"), "digests.js");
	writeFileSync(file, `${lines.join("\n")}\n`);
	const ran = await start(ABSTRACTS, [file], {
		LIMINAL_TODAY: TODAY,
		SEMANTIC_SCHOLAR_API: base,
		SEMANTIC_SCHOLAR_API_KEY: key,
		SEMANTIC_SCHOLAR_PAUSE_MS: "0",
		SEMANTIC_SCHOLAR_RETRY_MS: "0",
		ARXIV_PAUSE_MS: "0",
		...env,
	});
	return { ...ran, after: readFileSync(file, "utf8").trimEnd().split("\n") };
}

describe("abstracts from Semantic Scholar", () => {
	test("a DOI paper of the run's day without an abstract gets Semantic Scholar's abstract, and the file's other lines stay as they were", async () => {
		const s2 = await semanticScholar({
			"10.1038/s41591-026-04752-5": {
				body: { paperId: "abc", abstract: `  ${ABSTRACT}\n ` },
			},
		});
		const earlier = digestText("2026-11-10", [paper("doi:10.1000/earlier")]);
		const today = digestText(TODAY, [
			paper("doi:10.1038/s41591-026-04752-5", {
				pick: "surprise",
				pick_source: "https://www.nature.com/articles/d41586-026-00001-1",
			}),
		]);
		const ran = await fill([earlier, today], s2.base);
		expect(ran.code).toBe(0);
		expect(ran.after[0]).toBe(earlier);
		const [entry] = entriesOfLine(ran.after[1] as string);
		expect(entry).toMatchObject({
			id: "doi:10.1038/s41591-026-04752-5",
			pick: "surprise",
			abstract: ABSTRACT,
		});
		expect(s2.asked).toEqual([
			{
				path: "/paper/DOI:10.1038/s41591-026-04752-5?fields=abstract",
				key: KEY,
			},
		]);
		expect(ran.stdout).toContain("added 1 abstract");
	});

	test("a paper that has an abstract, an arXiv paper and a paper of an earlier day are not asked about", async () => {
		const s2 = await semanticScholar({});
		const lines = [
			digestText("2026-11-10", [paper("doi:10.1000/earlier")]),
			digestText(TODAY, [
				paper("doi:10.1000/has", { abstract: "Crossref gave this one." }),
				paper("arxiv:2611.01234", { url: "https://arxiv.org/abs/2611.01234" }),
			]),
		];
		const ran = await fill(lines, s2.base);
		expect(ran.code).toBe(0);
		expect(s2.asked).toEqual([]);
		expect(ran.after).toEqual(lines);
	});

	test("a paper Semantic Scholar doesn't know, or knows without an abstract, is named and stays without one", async () => {
		const s2 = await semanticScholar({
			"10.1000/bare": { body: { paperId: "def", abstract: null } },
		});
		const lines = [
			digestText(TODAY, [
				paper("doi:10.1000/unknown"),
				paper("doi:10.1000/bare"),
			]),
		];
		const ran = await fill(lines, s2.base);
		expect(ran.code).toBe(0);
		expect(ran.after).toEqual(lines);
		expect(ran.stderr).toContain(
			"abstracts.ts: Semantic Scholar doesn't know doi:10.1000/unknown",
		);
		expect(ran.stderr).toContain(
			"abstracts.ts: Semantic Scholar has no abstract for doi:10.1000/bare",
		);
	});

	test("a DOI with a . or .. path segment is not asked about at Semantic Scholar", async () => {
		const s2 = await semanticScholar({
			"10.1000/real": { body: { paperId: "abc", abstract: ABSTRACT } },
		});
		const lines = [
			digestText(TODAY, [paper("doi:10.1/../../paper/DOI:10.1000/real")]),
		];
		const ran = await fill(lines, s2.base);

		expect(s2.asked).toEqual([]);
		expect(ran.after).toEqual(lines);
	});

	test("without a Semantic Scholar key nothing is asked, the missing key is named and the run exits 1", async () => {
		const s2 = await semanticScholar({});
		const lines = [digestText(TODAY, [paper("doi:10.1000/bare")])];
		const ran = await fill(lines, s2.base, "", {}, runScriptProcess);
		expect(ran.code).toBe(1);
		expect(s2.asked).toEqual([]);
		expect(ran.after).toEqual(lines);
		expect(ran.stderr).toContain(
			"abstracts.ts: SEMANTIC_SCHOLAR_API_KEY is not set; no abstract asked for doi:10.1000/bare",
		);
	});

	test("a Semantic Scholar that refuses the key or answers an error is named, the paper stays without an abstract and the run exits 1", async () => {
		const s2 = await semanticScholar({
			"10.1000/refused": { status: 403, body: { message: "Forbidden" } },
			"10.1000/busy": { status: 429, body: { message: "Too Many Requests" } },
		});
		const lines = [
			digestText(TODAY, [
				paper("doi:10.1000/refused"),
				paper("doi:10.1000/busy"),
			]),
		];
		const ran = await fill(lines, s2.base);
		expect(ran.code).toBe(1);
		expect(ran.after).toEqual(lines);
		expect(ran.stderr).toContain(
			`abstracts.ts: Semantic Scholar answered HTTP 403 (${s2.base}/paper/DOI:10.1000/refused?fields=abstract): doi:10.1000/refused`,
		);
		expect(ran.stderr).toContain("answered HTTP 429");
	});

	test("a Semantic Scholar that answers 429 is asked again after a pause, up to 3 times, and the abstract it then gives is added", async () => {
		const s2 = await semanticScholar({
			"10.1000/later": { body: { abstract: ABSTRACT }, busy: 3 },
		});
		const ran = await fill(
			[digestText(TODAY, [paper("doi:10.1000/later")])],
			s2.base,
		);
		expect(ran.code).toBe(0);
		expect(s2.asked).toHaveLength(4);
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toBe(ABSTRACT);
	});

	test("security: the Semantic Scholar key goes only in the x-api-key header and never appears in what the run prints", async () => {
		const s2 = await semanticScholar({
			"10.1000/ok": { body: { abstract: ABSTRACT } },
			"10.1000/refused": { status: 403, body: { message: KEY } },
		});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/ok"),
					paper("doi:10.1000/refused"),
				]),
			],
			s2.base,
		);
		expect(s2.asked.map((a) => a.key)).toEqual([KEY, KEY]);
		for (const asked of s2.asked) {
			expect(asked.path).not.toContain(KEY);
		}
		expect(ran.stdout).not.toContain(KEY);
		expect(ran.stderr).not.toContain(KEY);
	});
});

const PUBLISHER_ABSTRACT =
	"We measured how resistance exercise changes lean mass loss. Across 412 adults followed for a year, the training group kept more lean mass than the control group & reported fewer falls. Strength sessions ran twice a week for twelve months, and lean mass was measured by scans at the start, at six months and at the end. The difference held across age groups and for both women and men, and it remained after adjusting for diet.";
const ARXIV_ID = "2507.11473";

describe("abstracts from the publisher, the preprint, then Semantic Scholar", () => {
	test("A DOI paper takes the abstract from its publisher page's description", async () => {
		const publisher = await publisherSite({
			"/article": fixture("publisher-full.html"),
		});
		const s2 = await semanticScholar({});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/article", { url: `${publisher.base}/article` }),
				]),
			],
			s2.base,
		);
		expect(ran.code).toBe(0);
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toBe(
			PUBLISHER_ABSTRACT,
		);
		expect(publisher.asked).toEqual(["/article"]);
		expect(s2.asked).toEqual([]);
		expect(ran.stdout).toContain("publisher gave the abstract");
	});

	test("A DOI paper whose page has no abstract takes its arXiv preprint's abstract", async () => {
		const publisher = await publisherSite({
			"/article": fixture("publisher-bare.html"),
		});
		const arxiv = await arxivSite({
			[ARXIV_ID]: fixture(`../oai-${ARXIV_ID}-arXiv.xml`),
		});
		const s2 = await semanticScholar({});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/article", {
						url: `${publisher.base}/article`,
						preprint: {
							server: "arXiv",
							url: `https://arxiv.org/abs/${ARXIV_ID}v2`,
						},
					}),
				]),
			],
			s2.base,
			KEY,
			{ ARXIV_OAI: arxiv.base },
		);
		expect(ran.code).toBe(0);
		expect(arxiv.asked).toEqual([ARXIV_ID]);
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toMatch(
			/^AI systems that "think" in human language offer a unique opportunity/,
		);
		expect(s2.asked).toEqual([]);
		expect(ran.stdout).toContain("arXiv gave the abstract");
	});

	test("A DOI paper with neither takes Semantic Scholar's abstract", async () => {
		const publisher = await publisherSite({
			"/article": fixture("publisher-bare.html"),
		});
		const s2 = await semanticScholar({
			"10.1000/article": { body: { abstract: ABSTRACT } },
		});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/article", { url: `${publisher.base}/article` }),
				]),
			],
			s2.base,
		);
		expect(ran.code).toBe(0);
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toBe(ABSTRACT);
		expect(s2.asked).toHaveLength(1);
		expect(ran.stdout).toContain("Semantic Scholar gave the abstract");
	});

	test("Papers without an abstract from the last 7 days are asked again; older ones are not", async () => {
		const s2 = await semanticScholar({
			"10.1000/day-6": { body: { abstract: ABSTRACT } },
			"10.1000/day-7": { body: { abstract: ABSTRACT } },
		});
		const older = digestText("2026-11-13", [paper("doi:10.1000/day-7")]);
		const ran = await fill(
			[
				older,
				digestText("2026-11-14", [paper("doi:10.1000/day-6")]),
				digestText(TODAY, [
					paper("doi:10.1000/day-0", { abstract: "Has one." }),
				]),
			],
			s2.base,
		);
		expect(ran.code).toBe(0);
		expect(s2.asked.map((asked) => asked.path)).toEqual([
			"/paper/DOI:10.1000/day-6?fields=abstract",
		]);
		expect(ran.after[0]).toBe(older);
		expect(entriesOfLine(ran.after[1] as string)[0]?.abstract).toBe(ABSTRACT);
	});

	test("A publisher page on a private address is never fetched", async () => {
		let privateRequests = 0;
		const privatePage = await serveUnlisted((_incoming, out) => {
			privateRequests += 1;
			out.writeHead(200, { "content-type": "text/html" });
			out.end(fixture("publisher-full.html"));
		});
		const s2 = await semanticScholar({
			"10.1000/article": { body: { abstract: ABSTRACT } },
		});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/article", { url: `${privatePage}/article` }),
				]),
			],
			s2.base,
		);
		expect(privateRequests).toBe(0);
		expect(ran.stderr).toContain("is not on the public internet");
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toBe(ABSTRACT);
	});

	test("A publisher description shorter than an abstract is not taken as one", async () => {
		const publisher = await publisherSite({
			"/article": fixture("publisher-blurb.html"),
		});
		const s2 = await semanticScholar({
			"10.1000/article": { body: { abstract: ABSTRACT } },
		});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/article", { url: `${publisher.base}/article` }),
				]),
			],
			s2.base,
		);
		expect(publisher.asked).toEqual(["/article"]);
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toBe(ABSTRACT);
		expect(ran.stdout).toContain("Semantic Scholar gave the abstract");
	});
});

describe("abstract text as stored", () => {
	test("A publisher abstract escaped twice is stored without its markup", async () => {
		const page = fixture("publisher-full.html").replace(
			"control group &amp; reported",
			"control group &amp;lt;i&amp;gt;reported&amp;lt;/i&amp;gt;",
		);
		const publisher = await publisherSite({ "/article": page });
		const s2 = await semanticScholar({});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/article", { url: `${publisher.base}/article` }),
				]),
			],
			s2.base,
		);
		expect(ran.code).toBe(0);
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toContain(
			"the control group reported fewer falls",
		);
	});

	test("An arXiv preprint abstract keeps its comparisons and tag names", async () => {
		const publisher = await publisherSite({
			"/article": fixture("publisher-bare.html"),
		});
		const record = fixture(`../oai-${ARXIV_ID}-arXiv.xml`).replace(
			/<abstract>[\s\S]*?<\/abstract>/,
			String.raw`<abstract>For $0&lt;b \leq 1$ the &lt;b&gt; tag stays.</abstract>`,
		);
		const arxiv = await arxivSite({ [ARXIV_ID]: record });
		const s2 = await semanticScholar({});
		const ran = await fill(
			[
				digestText(TODAY, [
					paper("doi:10.1000/article", {
						url: `${publisher.base}/article`,
						preprint: {
							server: "arXiv",
							url: `https://arxiv.org/abs/${ARXIV_ID}v2`,
						},
					}),
				]),
			],
			s2.base,
			KEY,
			{ ARXIV_OAI: arxiv.base },
		);
		expect(ran.code).toBe(0);
		expect(entriesOfLine(ran.after[0] as string)[0]?.abstract).toBe(
			String.raw`For $0<b \leq 1$ the <b> tag stays.`,
		);
	});
});
