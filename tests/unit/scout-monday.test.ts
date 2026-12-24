// Runs scout.yml's own commands against a stand-in
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import { siteData } from "../../scripts/deploy/build-site.ts";
import { closeServers, serve } from "../support/local-server.ts";
import {
	digestText,
	removeTempFolders,
	tempFolder,
} from "../support/run-script.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const WORKFLOW = readFileSync(
	join(ROOT, ".github/workflows/scout.yml"),
	"utf8",
);
const OLD = "10.5555/older";
const NEW = "10.5555/today";

afterEach(closeServers);
afterAll(removeTempFolders);

function paper(doi: string, title: string) {
	return {
		id: `doi:${doi}`,
		type: "paper",
		title: title,
		authors: ["Ada Lovelace"],
		abstract: "An abstract.",
		published: "2026-09-01",
		url: `https://doi.org/${doi}`,
	};
}

const DIGESTS = `${digestText("2026-09-01", [paper(OLD, "An Older Study")])}\n${digestText("2026-11-30", [paper(NEW, "Today's Study")])}\n`;

// A job's run steps, between two names
function stepsOf(job: string, first: string, last: string) {
	const from = WORKFLOW.indexOf(`\n  ${job}:\n`);
	assert.ok(from > -1, `missing job: ${job}`);
	const rest = WORKFLOW.slice(from + 1);
	const end = rest.slice(1).search(/\n {2}[a-z]+:\n/);
	const chunks = rest.slice(0, end === -1 ? rest.length : end + 1);
	const steps = chunks.split(/\n {6}- name: /).slice(1);
	const names = steps.map((step) => step.split("\n")[0]);
	assert.ok(names.includes(first) && names.includes(last), names.join(", "));
	return steps
		.slice(names.indexOf(first), names.indexOf(last) + 1)
		.map((step) => {
			const lines = step.split("\n");
			const at = lines.findIndex((line) => /^ {8}run:/.test(line));
			const inline = lines[at]?.replace(/^\s*run:\s*/, "") ?? "";
			const block = lines.slice(at + 1);
			const stop = block.findIndex((line) => !/^( {10}|$)/.test(line));
			return {
				name: lines[0] ?? "",
				run:
					inline === "|"
						? block.slice(0, stop === -1 ? block.length : stop).join("\n")
						: inline,
				secrets: [...step.matchAll(/(\w+): \$\{\{ secrets\.\w+ \}\}/g)].map(
					(match) => match[1] ?? "",
				),
			};
		});
}

type Pushed = { date: string; entry: { id: string; preprint?: unknown } };

async function standIn() {
	const site = siteData(DIGESTS);
	const events: string[] = [];
	const pushed: Pushed[] = [];
	const base = await serve(
		(incoming: IncomingMessage, outgoing: ServerResponse) => {
			const url = new URL(incoming.url ?? "/", "http://stand-in");
			const answer = (body: unknown, status = 200) => {
				outgoing.writeHead(status, { "content-type": "application/json" });
				outgoing.end(typeof body === "string" ? body : JSON.stringify(body));
			};
			if (url.pathname === "/data/index.json") {
				answer(site.index);
				return;
			}
			const month = site.months.get(url.pathname.slice("/data/".length));
			if (month !== undefined) {
				answer(month);
				return;
			}
			if (url.pathname === "/openalex/works") {
				const filter = url.searchParams.get("filter") ?? "";
				// Only the version lookup asks for authors
				if (url.searchParams.get("select")?.includes("authorships")) {
					events.push(`versions ${filter.slice("doi:".length)}`);
				}
				const found = filter.includes(OLD) && {
					title: "An Older Study",
					doi: `https://doi.org/${OLD}`,
					authorships: [{ author: { display_name: "Ada Lovelace" } }],
					locations: [{ landing_page_url: "https://arxiv.org/abs/2609.00001" }],
				};
				answer({ results: found ? [found] : [] });
				return;
			}
			if (url.pathname === "/api/sync/push") {
				events.push("push");
				let body = "";
				incoming.on("data", (chunk) => {
					body += chunk;
				});
				incoming.on("end", () => {
					const { entries } = JSON.parse(body) as { entries: Pushed[] };
					pushed.push(...entries);
					answer({
						results: entries.map(({ entry }) => ({
							id: entry.id,
							outcome: "added",
						})),
					});
				});
				return;
			}
			answer({}, 404);
		},
	);

	const folder = tempFolder("liminal-unit-monday-");
	symlinkSync(join(ROOT, "scripts"), join(folder, "scripts"));
	mkdirSync(join(folder, "site"));
	mkdirSync(join(folder, "bin"));
	// Stands for `date +%u`, a Monday
	writeFileSync(join(folder, "bin/date"), "#!/bin/sh\necho 1\n");
	chmodSync(join(folder, "bin/date"), 0o755);
	const env = {
		PATH: [
			join(folder, "bin"),
			dirname(process.execPath),
			"/usr/bin",
			"/bin",
		].join(delimiter),
		LIMINAL_ALLOW_LOCAL: process.env.LIMINAL_ALLOW_LOCAL ?? "",
		LIMINAL_URL: base,
		LIMINAL_CACHE: join(folder, "cache"),
		LIMINAL_TODAY: "2026-11-30",
		OPENALEX_API: `${base}/openalex`,
		CROSSREF_API: base,
		DOI_BASE: base,
		VERSIONS_BASE: base,
		PROCEEDINGS_BASE: base,
		SEMANTIC_SCHOLAR_API: base,
		VERSIONS_PAUSE_MS: "0",
		OPENALEX_PAUSE_MS: "1",
		SEMANTIC_SCHOLAR_PAUSE_MS: "1",
	};

	async function run(job: string, first: string, last: string) {
		for (const step of stepsOf(job, first, last)) {
			const secrets = Object.fromEntries(
				step.secrets.map((name) => [name, "test"]),
			);
			const failed = await new Promise<string | null>((done) =>
				execFile(
					"/bin/bash",
					["-e", "-c", step.run],
					{ cwd: folder, env: { ...env, ...secrets } },
					(error, _stdout, stderr) => done(error === null ? null : stderr),
				),
			);
			assert.equal(failed, null, `${step.name}: ${failed}`);
		}
	}
	return { folder: folder, events: events, pushed: pushed, run: run };
}

test("on a Monday the day's papers are sent before any older paper is looked up", async () => {
	const { folder, events, pushed, run } = await standIn();
	writeFileSync(join(folder, "site/digests.js"), DIGESTS);
	await run(
		"publish",
		"Link papers to their published versions",
		"Push the scout's entries",
	);
	expect(events).toEqual([`versions ${NEW}`, "push"]);
	expect(pushed.map((one) => one.entry.id)).toContain(`doi:${NEW}`);
});

test("the older papers' job reads the published files and sends only what it found, with the sync secrets alone", async () => {
	const { events, pushed, run } = await standIn();
	await run(
		"older",
		"Pull the published entries",
		"Push the older papers' new fields",
	);
	expect(events.at(-1)).toBe("push");
	expect(pushed).toHaveLength(1);
	expect(pushed[0]?.entry).toMatchObject({
		id: `doi:${OLD}`,
		preprint: { server: "arXiv" },
	});
});
