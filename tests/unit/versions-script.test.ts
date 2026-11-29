// The versions script, scripts/scout/web/versions.ts: which papers it checks and what it writes into the digests file.
import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import { closeServers, serve } from "./local-server.ts";
import {
	digestText,
	entriesOfLine,
	removeTempFolders,
	runScript,
	scriptPath,
	tempFolder,
} from "./run-script.ts";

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

// Crossref, OpenAlex and the Kafka paper's repository page, answering from the real answers.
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
	const today = await runScript(SCRIPT, [file], env);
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
