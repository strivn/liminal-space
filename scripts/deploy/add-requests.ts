// Run the connector's add requests
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isArxivId, normalizeId } from "../../shared/arxiv-id.ts";
import {
	type AddItemResult,
	type AddPayload,
	isDoiId,
	type QueuedAnswer,
	type RequestUpdate,
} from "../../shared/connector-protocol.ts";
import {
	errorCode,
	isJsonObject,
	type JsonObject,
} from "../../shared/narrow.ts";
import { type PaperClaim, paperClaimOf } from "../../shared/paper-claim.ts";
import { requestWithRetry, SyncFailure, siteBase } from "./site-requests.ts";

const USAGE =
	"usage: node scripts/deploy/add-requests.ts run <digests file> <results file> | " +
	"report <results file> <push outcome> [<push output file>]";
const STOPPED = "the add run stopped before it finished";
const SECRET_NAMES = [
	"ACCESS_SYNC_ID",
	"ACCESS_SYNC_SECRET",
	"CLOUDFLARE_API_TOKEN",
];

type Queued = QueuedAnswer["requests"][number];

type Finished = RequestUpdate & {
	result: NonNullable<RequestUpdate["result"]>;
};

export type ScriptRun = {
	status: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
};

export function scriptTimeoutMs(value: string | undefined): number {
	if (value === undefined || value === "") {
		return DEFAULT_SCRIPT_TIMEOUT_MS;
	}
	if (!/^[1-9]\d*$/.test(value) || Number(value) > MAX_TIMER_MS) {
		throw new SyncFailure(
			`ADD_SCRIPT_TIMEOUT_MS must be a positive whole number of milliseconds, at most ${MAX_TIMER_MS}`,
		);
	}
	return Number(value);
}

// 5 minutes per script
const DEFAULT_SCRIPT_TIMEOUT_MS = 300000;
// Longest timer: 32 bits
const MAX_TIMER_MS = 2147483647;

export type Outcome = { outcome: AddItemResult["outcome"]; reason?: string };

function syncHeaders(): Record<string, string> {
	const clientId = process.env.ACCESS_SYNC_ID;
	const clientSecret = process.env.ACCESS_SYNC_SECRET;
	if (!clientId || !clientSecret) {
		throw new SyncFailure(
			"ACCESS_SYNC_ID and ACCESS_SYNC_SECRET must both be set",
		);
	}
	return {
		"Content-Type": "application/json",
		"CF-Access-Client-Id": clientId,
		"CF-Access-Client-Secret": clientSecret,
	};
}

async function fetchQueued(headers: Record<string, string>): Promise<Queued[]> {
	const text = await requestWithRetry(
		`${siteBase()}/api/sync/requests`,
		{ method: "GET", headers: headers, body: null },
		"add-requests",
		"the site",
	);
	let answer: unknown;
	try {
		answer = JSON.parse(text);
	} catch {
		answer = null;
	}
	if (!isJsonObject(answer) || !Array.isArray(answer.requests)) {
		throw new SyncFailure("the site's list of requests can't be read");
	}
	const list: Queued[] = [];
	for (const one of answer.requests) {
		if (
			!isJsonObject(one) ||
			typeof one.id !== "string" ||
			(one.kind !== "papers" && one.kind !== "links") ||
			!isJsonObject(one.payload)
		) {
			throw new SyncFailure("the site's list of requests can't be read");
		}
		list.push({
			id: one.id,
			kind: one.kind,
			payload: one.payload as AddPayload,
		});
	}
	return list;
}

async function sendUpdate(
	headers: Record<string, string>,
	update: RequestUpdate,
): Promise<void> {
	await requestWithRetry(
		`${siteBase()}/api/sync/requests`,
		{ method: "POST", headers: headers, body: JSON.stringify(update) },
		"add-requests",
		"the site",
	);
}

function scriptEnvironment(): NodeJS.ProcessEnv {
	const kept: NodeJS.ProcessEnv = {};
	for (const name of Object.keys(process.env)) {
		if (!SECRET_NAMES.includes(name)) {
			kept[name] = process.env[name];
		}
	}
	return kept;
}

export function runScript(
	script: string,
	args: string[],
	timeoutMs: number,
): ScriptRun {
	const path = fileURLToPath(new URL(script, import.meta.url));
	const ran = spawnSync(process.execPath, [path].concat(args), {
		encoding: "utf8",
		env: scriptEnvironment(),
		timeout: timeoutMs,
		killSignal: "SIGKILL",
	});
	process.stdout.write(ran.stdout || "");
	process.stderr.write(ran.stderr || "");
	const timedOut =
		ran.error !== undefined && errorCode(ran.error) === "ETIMEDOUT";
	if (timedOut) {
		console.error(
			`add-requests.ts: ${script.replace("./", "")} took longer than ${timeoutMs} ms and was stopped`,
		);
	}
	return {
		status: ran.status,
		stdout: ran.stdout || "",
		stderr: ran.stderr || "",
		timedOut: timedOut,
	};
}

function linesOf(text: string) {
	return text.split("\n").filter((line) => line.trim() !== "");
}

function leftoverReason(script: string, run: ScriptRun, last: string | null) {
	if (run.timedOut) {
		return `${script} took longer than its time limit and was stopped`;
	}
	if (last !== null) {
		return last;
	}
	return `${script} ended with exit code ${run.status} without naming it`;
}

// Read outcomes from script output
function paperOutcomes(
	script: string,
	asked: string[],
	run: ScriptRun,
	idOf: (printed: string) => string | null,
) {
	const outcomes = new Map<string, Outcome>();
	for (const line of linesOf(run.stdout)) {
		const appended = line.match(/^appended (\S+) /);
		const id = idOf(appended?.[1] ?? "");
		if (id !== null) {
			outcomes.set(id, { outcome: "added" });
		}
	}
	let last: string | null = null;
	const prefix = `${script}: `;
	for (const line of linesOf(run.stderr)) {
		if (!line.startsWith(prefix)) {
			continue;
		}
		const body = line.slice(prefix.length);
		const oai = "not fetched because OAI-PMH ";
		if (body.startsWith(oai)) {
			const colon = body.indexOf(": ");
			const what = body.slice(oai.length, colon);
			for (const match of body.slice(colon + 2).matchAll(/([^\s,()]+) \(/g)) {
				if (match[1] !== undefined) {
					outcomes.set(match[1], {
						outcome: "failed",
						reason: `not fetched: OAI-PMH ${what}`,
					});
				}
			}
			continue;
		}
		// "<problem>: <id>, <id>" lines
		const colon = body.lastIndexOf(": ");
		let named: string[] = [];
		if (colon > 0) {
			named = body.slice(colon + 2).split(", ");
		}
		if (named.length === 0 || !named.every((id) => asked.includes(id))) {
			last = body;
			continue;
		}
		const problem = body.slice(0, colon);
		for (const id of named) {
			if (problem.startsWith("already in ") && problem.endsWith(", skipped")) {
				outcomes.set(id, { outcome: "already there" });
			} else {
				outcomes.set(id, { outcome: "failed", reason: problem });
			}
		}
	}
	return {
		outcomes: outcomes,
		leftover: leftoverReason(script, run, last),
	};
}

function itemResult(
	id: string,
	found: Outcome | undefined,
	leftover: string,
): AddItemResult {
	if (found === undefined) {
		return { id: id, outcome: "failed", reason: leftover };
	}
	if (found.outcome === "failed") {
		return { id: id, outcome: "failed", reason: found.reason || leftover };
	}
	return { id: id, outcome: found.outcome };
}

function claimEntryId(claim: PaperClaim) {
	if (claim.doi !== undefined) {
		return `doi:${claim.doi.toLowerCase()}`;
	}
	return `url:${claim.url}`;
}

function claimId(claim: PaperClaim) {
	if (claim.doi !== undefined) {
		return claimEntryId(claim);
	}
	return claim.url;
}

function metadataOf(payload: AddPayload): (PaperClaim | string)[] {
	if (!("metadata" in payload) || !Array.isArray(payload.metadata)) {
		return [];
	}
	return payload.metadata.map((paper) => {
		const claim = paperClaimOf(paper);
		if (Array.isArray(claim)) {
			return `not a paper's metadata: ${claim.join("; ")}`;
		}
		return claim;
	});
}

function handleMetadata(
	file: string,
	metadata: (PaperClaim | string)[],
	folder: string,
	requestId: string,
	timeoutMs: number,
): AddItemResult[] {
	const items: AddItemResult[] = [];
	for (let k = 0; k < metadata.length; k++) {
		const claim = metadata[k];
		if (claim === undefined) {
			continue;
		}
		if (typeof claim === "string") {
			items.push({ id: `paper ${k + 1}`, outcome: "failed", reason: claim });
			continue;
		}
		const claimFile = join(
			folder,
			`${requestId.replace(/[^A-Za-z0-9-]/g, "_")}-paper-${k + 1}.json`,
		);
		writeFileSync(claimFile, JSON.stringify(claim));
		const run = runScript(
			"../scout/web/paper.ts",
			["--append", file, "--ad-hoc", claimFile],
			timeoutMs,
		);
		const entryId = claimEntryId(claim);
		const read = paperOutcomes("paper.ts", [entryId], run, (printed) =>
			printed === entryId ? printed : null,
		);
		const item = itemResult(
			claimId(claim),
			read.outcomes.get(entryId),
			read.leftover,
		);
		// Strip the redundant id prefix
		if (item.reason?.startsWith(`refused ${entryId}: `)) {
			item.reason = item.reason.slice(`refused ${entryId}: `.length);
		}
		items.push(item);
	}
	return items;
}

function handlePapers(
	file: string,
	given: string[],
	metadata: (PaperClaim | string)[],
	folder: string,
	requestId: string,
	timeoutMs: number,
): AddItemResult[] {
	// Other ids never reach scripts
	const items: AddItemResult[] = [];
	const ids: string[] = [];
	const dois: string[] = [];
	for (const id of given) {
		const normalized = normalizeId(id);
		if (isArxivId(normalized)) {
			ids.push(normalized);
		} else if (isDoiId(id)) {
			dois.push(id.toLowerCase());
		}
	}
	let outcomes = new Map<string, Outcome>();
	let leftover = "";
	// "--" ends the options
	if (ids.length > 0) {
		const run = runScript(
			"../scout/arxiv/arxiv.ts",
			["--append", file, "--ad-hoc", "--"].concat(ids),
			timeoutMs,
		);
		const read = paperOutcomes("arxiv.ts", ids, run, (printed) =>
			printed.startsWith("arxiv:") ? printed.slice("arxiv:".length) : null,
		);
		outcomes = read.outcomes;
		leftover = read.leftover;
	}
	let doiOutcomes = new Map<string, Outcome>();
	let doiLeftover = "";
	if (dois.length > 0) {
		const run = runScript(
			"../scout/proceedings/proceedings.ts",
			["--append", file, "--crossref", "--ad-hoc", "--"].concat(dois),
			timeoutMs,
		);
		const read = paperOutcomes("proceedings.ts", dois, run, (printed) =>
			printed.startsWith("doi:") ? printed : null,
		);
		doiOutcomes = read.outcomes;
		doiLeftover = read.leftover;
	}
	const added: string[] = [];
	for (const id of given) {
		const normalized = normalizeId(id);
		if (isArxivId(normalized)) {
			const item = itemResult(id, outcomes.get(normalized), leftover);
			items.push(item);
			if (item.outcome === "added") {
				added.push(normalized);
			}
		} else if (isDoiId(id)) {
			items.push(
				itemResult(id, doiOutcomes.get(id.toLowerCase()), doiLeftover),
			);
		} else {
			const kind = id.startsWith("doi:") ? "a DOI" : "an arXiv id";
			items.push({ id: id, outcome: "failed", reason: `not ${kind}` });
		}
	}
	items.push(...handleMetadata(file, metadata, folder, requestId, timeoutMs));
	// A missing figure is fine
	if (added.length > 0) {
		runScript("../scout/arxiv/figure.ts", [file].concat(added), timeoutMs);
	}
	return items;
}

function linkNames(link: JsonObject, number: number) {
	const names = [`entry ${number}`];
	if (typeof link.url === "string") {
		names.push(link.url, `url:${link.url}`);
	}
	if (typeof link.id === "string") {
		names.push(link.id);
	}
	if (typeof link.title === "string") {
		names.push(`"${link.title}"`);
	}
	return names;
}

function setOutcome(
	outcomes: Map<number, Outcome>,
	links: JsonObject[],
	name: string,
	outcome: Outcome,
) {
	for (let k = 0; k < links.length; k++) {
		if (outcomes.has(k)) continue;
		const link = links[k];
		if (link !== undefined && linkNames(link, k + 1).includes(name)) {
			outcomes.set(k, outcome);
			return true;
		}
	}
	return false;
}

export function linkOutcomes(
	links: JsonObject[],
	run: ScriptRun,
): { outcomes: Map<number, Outcome>; leftover: string } {
	const outcomes = new Map<number, Outcome>();
	for (const line of linesOf(run.stdout)) {
		const added = line.match(/^added (\S+)/);
		if (added !== null && added[1] !== undefined) {
			setOutcome(outcomes, links, added[1], { outcome: "added" });
		}
	}
	let last: string | null = null;
	const prefix = "digests.ts: ";
	for (const line of linesOf(run.stderr)) {
		if (!line.startsWith(prefix)) {
			continue;
		}
		const body = line.slice(prefix.length);
		const skipped = body.match(
			/^already (?:in .+|added in this call), skipped: (.+)$/,
		);
		const refused = body.match(/^refused (.+?): (.+)$/);
		let claimed = false;
		if (skipped !== null && skipped[1] !== undefined) {
			claimed = setOutcome(outcomes, links, skipped[1], {
				outcome: "already there",
			});
		} else if (refused !== null && refused[1] !== undefined) {
			claimed = setOutcome(outcomes, links, refused[1], {
				outcome: "failed",
				reason: `refused: ${refused[2]}`,
			});
		}
		if (!claimed && body !== "nothing added") {
			last = body;
		}
	}
	return {
		outcomes: outcomes,
		leftover: leftoverReason("digests.ts", run, last),
	};
}

function handleLinks(
	file: string,
	links: JsonObject[],
	folder: string,
	requestId: string,
	timeoutMs: number,
): AddItemResult[] {
	// Links go in a file
	const itemsFile = join(
		folder,
		`${requestId.replace(/[^A-Za-z0-9-]/g, "_")}.json`,
	);
	writeFileSync(itemsFile, JSON.stringify(links));
	const run = runScript(
		"../digests/digests.ts",
		["add", file, itemsFile, "--ad-hoc"],
		timeoutMs,
	);
	const read = linkOutcomes(links, run);
	const items: AddItemResult[] = [];
	const added: string[] = [];
	for (let k = 0; k < links.length; k++) {
		const id = linkId(links[k], k);
		const item = itemResult(id, read.outcomes.get(k), read.leftover);
		items.push(item);
		if (item.outcome === "added") {
			added.push(id);
		}
	}
	// Missing descriptions stay missing
	if (added.length > 0) {
		runScript("../scout/web/describe.ts", [file].concat(added), timeoutMs);
	}
	return items;
}

function linkId(link: unknown, index: number) {
	if (isJsonObject(link) && typeof link.url === "string") {
		return link.url;
	}
	return `link ${index + 1}`;
}

function namesOf(request: Queued): string[] {
	const payload = request.payload;
	if ("papers" in payload && Array.isArray(payload.papers)) {
		const names = payload.papers.map((id) => String(id));
		metadataOf(payload).forEach((claim, k) => {
			names.push(typeof claim === "string" ? `paper ${k + 1}` : claimId(claim));
		});
		return names;
	}
	const names: string[] = [];
	if ("links" in payload && Array.isArray(payload.links)) {
		for (let k = 0; k < payload.links.length; k++) {
			names.push(linkId(payload.links[k], k));
		}
	}
	return names;
}

function statusOf(items: AddItemResult[]): "done" | "failed" {
	if (items.some((item) => item.outcome !== "failed")) {
		return "done";
	}
	return "failed";
}

function saveResults(resultsFile: string, results: Finished[]) {
	writeFileSync(resultsFile, `${JSON.stringify(results, null, "\t")}\n`);
}

async function run(file: string, resultsFile: string) {
	// Bad limit stops before queue
	const timeoutMs = scriptTimeoutMs(process.env.ADD_SCRIPT_TIMEOUT_MS);
	const headers = syncHeaders();
	const requests = await fetchQueued(headers);
	console.log(`${requests.length} queued requests`);
	const folder = mkdtempSync(join(tmpdir(), "liminal-add-"));
	const results: Finished[] = [];
	let added = 0;
	for (const request of requests) {
		// Results start as stopped
		// biome-ignore lint/performance/noAwaitInLoops: requests append to one digests file, one after another
		await sendUpdate(headers, { id: request.id, status: "running" });
		const result: Finished = {
			id: request.id,
			status: "failed",
			result: {
				items: namesOf(request).map((name) => ({
					id: name,
					outcome: "failed",
					reason: STOPPED,
				})),
			},
		};
		results.push(result);
		saveResults(resultsFile, results);

		console.log(`request ${request.id}: ${request.kind}`);
		let items: AddItemResult[];
		if (request.kind === "papers") {
			const payload = request.payload;
			let ids: string[] = [];
			if ("papers" in payload && Array.isArray(payload.papers)) {
				ids = payload.papers.map((id) => String(id));
			}
			items = handlePapers(
				file,
				ids,
				metadataOf(payload),
				folder,
				request.id,
				timeoutMs,
			);
		} else {
			const payload = request.payload;
			let links: JsonObject[] = [];
			if ("links" in payload && Array.isArray(payload.links)) {
				links = payload.links.filter((link) => isJsonObject(link));
			}
			items = handleLinks(file, links, folder, request.id, timeoutMs);
		}
		result.status = statusOf(items);
		result.result.items = items;
		saveResults(resultsFile, results);
		for (const item of items) {
			if (item.outcome === "added") {
				added += 1;
			}
		}
		console.log(`request ${request.id}: ${result.status}`);
	}
	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`handled=${results.length}\nadded=${added}\n`,
		);
	}
}

function pushRefusals(outputFile: string | null): Map<string, string> | null {
	if (outputFile === null || !existsSync(outputFile)) {
		return null;
	}
	const lines = linesOf(readFileSync(outputFile, "utf8"));
	const last = lines[lines.length - 1] || "";
	if (!/^added \d+, filled \d+, already there \d+, refused \d+$/.test(last)) {
		return null;
	}
	const refused = new Map<string, string>();
	for (const line of lines) {
		const match = line.match(/^refused line \d+ entry \d+ (\S+): (.+)$/);
		if (match !== null && match[1] !== undefined && match[2] !== undefined) {
			refused.set(match[1], match[2]);
		}
	}
	return refused;
}

function entryIdOf(item: AddItemResult) {
	const normalized = normalizeId(item.id);
	if (isArxivId(normalized)) {
		return `arxiv:${normalized}`;
	}
	if (isDoiId(item.id)) {
		return item.id.toLowerCase();
	}
	return `url:${item.id}`;
}

async function report(
	resultsFile: string,
	pushOutcome: string,
	pushOutput: string | null,
) {
	if (!existsSync(resultsFile)) {
		console.log("no requests were handled");
		return;
	}
	const headers = syncHeaders();
	const results: Finished[] = JSON.parse(readFileSync(resultsFile, "utf8"));
	const refusals = pushRefusals(pushOutput);
	for (const result of results) {
		for (const item of result.result.items) {
			if (item.outcome !== "added") {
				continue;
			}
			if (refusals !== null) {
				// Only refused entries failed
				const problems = refusals.get(entryIdOf(item));
				if (problems !== undefined) {
					item.outcome = "failed";
					item.reason = `appended, but the site refused it: ${problems}`;
				}
			} else if (pushOutcome !== "success") {
				// No push answer: all failed
				item.outcome = "failed";
				item.reason = "appended, but the push to the site failed";
			}
		}
		result.status = statusOf(result.result.items);
	}
	const sent = await Promise.allSettled(
		results.map((result) => sendUpdate(headers, result)),
	);
	let failed = 0;
	for (let k = 0; k < sent.length; k++) {
		const outcome = sent[k];
		const result = results[k];
		if (outcome === undefined || result === undefined) {
			continue;
		}
		if (outcome.status === "rejected") {
			failed += 1;
			console.error(
				`add-requests.ts: request ${result.id} not reported: ${String(outcome.reason)}`,
			);
		} else {
			console.log(`reported ${result.id} ${result.status}`);
		}
	}
	if (failed > 0) {
		process.exitCode = 1;
	}
}

async function main(args: string[]) {
	const command = args[0];
	const first = args[1];
	const second = args[2];
	const third = args[3];
	let fits = args.length === 3;
	if (command === "report") {
		fits = args.length === 3 || args.length === 4;
	}
	if (!fits || first === undefined || second === undefined) {
		console.error(USAGE);
		process.exitCode = 1;
		return;
	}
	try {
		if (command === "run") {
			await run(first, second);
		} else if (command === "report") {
			await report(first, second, third || null);
		} else {
			console.error(USAGE);
			process.exitCode = 1;
		}
	} catch (error) {
		if (!(error instanceof SyncFailure)) {
			throw error;
		}
		console.error(`add-requests.ts: ${error.message}`);
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
