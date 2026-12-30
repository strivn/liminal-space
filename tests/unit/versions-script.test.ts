import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import { digestText, entriesOfLine } from "../support/entries.ts";
import { closeServers, serve } from "../support/local-server.ts";
import {
	removeTempFolders,
	runScript,
	runScriptProcess,
	scriptPath,
	tempFolder,
} from "../support/run-script.ts";

const SCRIPT = scriptPath("scout/web/versions.ts");
const PARROTS = "On the Dangers of Stochastic Parrots";
const KAFKA = "Kafka in the Age of AI and the Futility of Privacy as Control";

afterEach(closeServers);
afterAll(removeTempFolders);

function fixture(name: string) {
	return readFileSync(
		new URL(`../fixtures/versions/${name}`, import.meta.url),
		"utf8",
	);
}

function paper(id: string, title: string, firstAuthor: string) {
	return {
		id: id,
		type: "paper",
		title: title,
		authors: [firstAuthor],
		published: "2026-11-01",
		url: `https://doi.org/${id.replace(/^doi:/, "")}`,
	};
}

async function standIn() {
	const answers: Record<string, string> = {
		"/works/10.1145/3442188.3445922": fixture("crossref-acm.json"),
		"/works/10.2139/ssrn.4685553": fixture("crossref-ssrn.json"),
		"/openalex/works": fixture("openalex-ssrn.json"),
		"/faculty_scholarship/3820": fixture("bu-law-page.html"),
	};
	const base = await serve(
		(incoming: IncomingMessage, outgoing: ServerResponse) => {
			const path = new URL(incoming.url ?? "/", "http://stand-in").pathname;
			outgoing.writeHead(answers[path] === undefined ? 404 : 200, {
				"content-type": path.endsWith("json")
					? "application/json"
					: "text/html",
			});
			outgoing.end(answers[path] ?? "");
		},
	);
	return {
		CROSSREF_API: base,
		OPENALEX_API: `${base}/openalex`,
		VERSIONS_BASE: base,
		VERSIONS_PAUSE_MS: "0",
		LIMINAL_TODAY: "2026-11-29",
	};
}

test("the script adds versions to today's papers, and with --all to every paper that lacks them", async () => {
	const env = await standIn();
	const file = join(tempFolder("liminal-unit-versions-"), "digests.js");
	const older = digestText("2026-11-01", [
		paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
	]);
	writeFileSync(
		file,
		`${older}\n${digestText("2026-11-29", [paper("doi:10.2139/ssrn.4685553", KAFKA, "Daniel J. Solove")])}\n`,
	);
	const today = await runScriptProcess(SCRIPT, [file], env);
	expect(today.code).toBe(0);
	expect(today.stdout).toContain("versions: 1 of 1 papers");
	const [first, second] = readFileSync(file, "utf8").trim().split("\n");
	expect(first).toBe(older);
	const [kafka] = entriesOfLine(second ?? "");
	expect(kafka?.preprint).toMatchObject({ server: "SSRN" });
	expect(kafka?.camera_ready).toMatchObject({
		venue: "Boston University Law Review",
	});
	const all = await runScript(SCRIPT, [file, "--all"], env);
	expect(all.code).toBe(0);
	expect(all.stdout).toContain("versions: 1 of 1 papers");
	const [parrots] = entriesOfLine(
		readFileSync(file, "utf8").trim().split("\n")[0] ?? "",
	);
	expect(parrots?.camera_ready_pdf).toBe(
		"https://dl.acm.org/doi/pdf/10.1145/3442188.3445922",
	);
});

test("the script stops starting papers once its time budget is spent, newest first, and keeps what it found", async () => {
	const env = await standIn();
	const file = join(tempFolder("liminal-unit-versions-"), "digests.js");
	const older = digestText("2026-11-01", [
		paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
	]);
	const newer = digestText("2026-11-29", [
		paper("doi:10.2139/ssrn.4685553", KAFKA, "Daniel J. Solove"),
	]);
	writeFileSync(file, `${older}\n${newer}\n`);
	const ran = await runScript(SCRIPT, [file, "--all"], {
		...env,
		VERSIONS_PAUSE_MS: "1500",
		VERSIONS_BUDGET_MS: "1000",
	});
	expect(ran.code).toBe(0);
	expect(ran.stdout).toContain("1 papers wait for the next run");
	expect(ran.stdout).toContain("versions: 1 of 2 papers");
	const [first, second] = readFileSync(file, "utf8").trim().split("\n");
	expect(first).toBe(older);
	expect(entriesOfLine(second ?? "")[0]?.preprint).toMatchObject({
		server: "SSRN",
	});
});

// Records every OpenAlex question, finds nothing unless told
async function openalexStandIn(
	reply: (dois: string[]) => { status?: number; results?: unknown[] },
	pages: Record<string, string> = {},
) {
	const asked: string[][] = [];
	const base = await serve(
		(incoming: IncomingMessage, outgoing: ServerResponse) => {
			const url = new URL(incoming.url ?? "/", "http://stand-in");
			if (url.pathname !== "/openalex/works") {
				const page = pages[url.pathname];
				outgoing.writeHead(page === undefined ? 404 : 200, {
					"content-type": "text/html",
				});
				outgoing.end(page ?? "");
				return;
			}
			const filter = url.searchParams.get("filter") ?? "";
			const dois = filter.slice("doi:".length).split("|");
			asked.push(dois);
			const { status = 200, results = [] } = reply(dois);
			outgoing.writeHead(status, { "content-type": "application/json" });
			outgoing.end(JSON.stringify({ results: results }));
		},
	);
	return {
		asked: asked,
		env: {
			CROSSREF_API: base,
			OPENALEX_API: `${base}/openalex`,
			DOI_BASE: `${base}/doi`,
			VERSIONS_BASE: base,
			VERSIONS_PAUSE_MS: "0",
			LIMINAL_TODAY: "2026-11-29",
		},
	};
}

function digestsFile(entries: unknown[]) {
	const file = join(tempFolder("liminal-unit-versions-"), "digests.js");
	writeFileSync(file, `${digestText("2026-11-29", entries)}\n`);
	return file;
}

const numbered = (count: number, id: (n: number) => string) =>
	Array.from({ length: count }, (_, n) =>
		paper(id(n), `A Study of Case ${n}`, "Ada Lovelace"),
	);

const arxivPapers = (count: number) =>
	numbered(count, (n) => `arxiv:2611.${String(n + 1).padStart(5, "0")}`);

function workOf(entry: { title: string }, doi: string, addresses: string[]) {
	return {
		title: entry.title,
		doi: `https://doi.org/${doi}`,
		authorships: [{ author: { display_name: "Ada Lovelace" } }],
		locations: addresses.map((address) => ({
			landing_page_url: address,
			source: { type: "journal" },
		})),
	};
}

test("120 waiting papers are asked about in 3 OpenAlex requests", async () => {
	const { asked, env } = await openalexStandIn(() => ({}));
	const ran = await runScript(SCRIPT, [digestsFile(arxivPapers(120))], env);
	expect(ran.code).toBe(0);
	expect(asked.map((dois) => dois.length)).toEqual([50, 50, 20]);
	expect(new Set(asked.flat()).size).toBe(120);
});

test("a failed OpenAlex request costs only its own papers, which are asked about again", async () => {
	const papers = numbered(120, (n) => `doi:10.5555/case.${n}`);
	let requests = 0;
	const { asked, env } = await openalexStandIn((dois) => {
		requests += 1;
		if (requests === 2) {
			return { status: 500 };
		}
		return {
			results: dois.map((doi) => {
				const n = Number(doi.split(".").at(-1));
				return workOf({ title: `A Study of Case ${n}` }, doi, [
					`https://arxiv.org/abs/2611.${String(n + 1).padStart(5, "0")}`,
				]);
			}),
		};
	});
	const file = digestsFile(papers);
	const first = await runScript(SCRIPT, [file], env);
	expect(first.code).toBe(0);
	expect(first.stdout).toContain("versions: 70 of 120 papers");
	const again = await runScript(SCRIPT, [file], env);
	expect(again.code).toBe(0);
	expect(asked.at(-1)).toEqual(asked[1]);
	expect(again.stdout).toContain("versions: 50 of 120 papers");
});

test("a published record listed under the publisher's DOI reaches the arXiv paper it names", async () => {
	const papers = arxivPapers(2);
	const pages: Record<string, string> = {};
	const works = papers.map((each, n) => {
		pages[`/articles/${n}`] = [
			`<meta name="citation_title" content="${each.title}">`,
			'<meta name="citation_author" content="Lovelace, Ada">',
			`<meta name="citation_journal_title" content="Journal ${n}">`,
		].join("\n");
		return workOf(each, `10.5555/journal.${n}`, [
			`https://publisher.example.org/articles/${n}`,
			`https://arxiv.org/abs/2611.${String(n + 1).padStart(5, "0")}v2`,
		]);
	});
	// Answered in the other order
	const { env } = await openalexStandIn(
		() => ({ results: works.toReversed() }),
		pages,
	);
	const file = digestsFile(papers);
	const ran = await runScript(SCRIPT, [file], env);
	expect(ran.code).toBe(0);
	const stored = entriesOfLine(readFileSync(file, "utf8").trim());
	expect(stored.map((each) => each.camera_ready)).toMatchObject([
		{ venue: "Journal 0" },
		{ venue: "Journal 1" },
	]);
});

test("a paper whose answer is already in hand is not paced", async () => {
	const { asked, env } = await openalexStandIn(() => ({}));
	const ran = await runScript(SCRIPT, [digestsFile(arxivPapers(3))], {
		...env,
		VERSIONS_PAUSE_MS: "5000",
		VERSIONS_BUDGET_MS: "4000",
	});
	expect(ran.code).toBe(0);
	expect(ran.stdout).not.toContain("wait for the next run");
	expect(asked).toHaveLength(1);
});
