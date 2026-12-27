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
import { basename, join } from "node:path";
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
import { OUTCOMES_FILE_NAME, readOutcomes } from "../lib/add-outcomes.ts";
import {
	askSite,
	parseAnswer,
	SyncFailure,
	syncHeaders,
} from "./site-requests.ts";

const USAGE =
	"usage: node scripts/deploy/add-requests.ts run <digests file> <results file> | " +
	"report <results file> <push outcome> [<push output file>]";
const STOPPED = "the add run stopped before it finished";
const REQUESTS_PATH = "api/sync/requests";
const SECRET_NAMES = [
	"ACCESS_SYNC_ID",
	"ACCESS_SYNC_SECRET",
	"CLOUDFLARE_API_TOKEN",
];

type Queued = QueuedAnswer["requests"][number];

type Finished = RequestUpdate & {
	result: NonNullable<RequestUpdate["result"]>;
};

type ScriptRun = {
	status: number | null;
	stdout: string;
	timedOut: boolean;
};

type Outcome = Omit<AddItemResult, "id">;

type AddRun = { outcomes: Map<string, Outcome>; unanswered: string };

type Target = {
	file: string;
	folder: string;
	requestId: string;
	timeoutMs: number;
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

async function fetchQueued(headers: Record<string, string>): Promise<Queued[]> {
	const answer = parseAnswer(
		await askSite("add-requests", REQUESTS_PATH, headers),
	);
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
	await askSite("add-requests", REQUESTS_PATH, headers, JSON.stringify(update));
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
	added: NodeJS.ProcessEnv = {},
): ScriptRun {
	const path = fileURLToPath(new URL(script, import.meta.url));
	const ran = spawnSync(process.execPath, [path].concat(args), {
		encoding: "utf8",
		env: { ...scriptEnvironment(), ...added },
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
		timedOut: timedOut,
	};
}

function unansweredReason(
	script: string,
	run: ScriptRun,
	stopped: string | undefined,
) {
	const name = basename(script);
	if (run.timedOut) {
		return `${name} took longer than its time limit and was stopped`;
	}
	return (
		stopped ?? `${name} ended with exit code ${run.status} without naming it`
	);
}

// Outcomes for the asked ids
export function runAddScript(
	script: string,
	args: string[],
	asked: string[],
	target: Pick<Target, "folder" | "timeoutMs">,
): AddRun {
	const file = join(
		mkdtempSync(join(target.folder, "outcomes-")),
		"outcomes.jsonl",
	);
	const run = runScript(script, args, target.timeoutMs, {
		[OUTCOMES_FILE_NAME]: file,
	});
	const outcomes = new Map<string, Outcome>();
	let stopped: string | undefined;
	for (const { id, ...outcome } of readOutcomes(file)) {
		if (id === null) {
			stopped = outcome.reason;
		} else if (asked.includes(id)) {
			outcomes.set(id, outcome);
		}
	}
	return {
		outcomes: outcomes,
		unanswered: unansweredReason(script, run, stopped),
	};
}

function itemResult(id: string, run: AddRun, asked: string): AddItemResult {
	const found = run.outcomes.get(asked);
	if (found === undefined) {
		return { id: id, outcome: "failed", reason: run.unanswered };
	}
	return { id: id, ...found };
}

function requestFile(target: Target, ending: string) {
	const name = target.requestId.replace(/[^A-Za-z0-9-]/g, "_");
	return join(target.folder, `${name}${ending}.json`);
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
	target: Target,
	metadata: (PaperClaim | string)[],
): AddItemResult[] {
	return metadata.map((claim, k) => {
		if (typeof claim === "string") {
			return { id: `paper ${k + 1}`, outcome: "failed", reason: claim };
		}
		const claimFile = requestFile(target, `-paper-${k + 1}`);
		writeFileSync(claimFile, JSON.stringify(claim));
		const entryId = claimEntryId(claim);
		const run = runAddScript(
			"../scout/web/paper.ts",
			["--append", target.file, "--ad-hoc", claimFile],
			[entryId],
			target,
		);
		return itemResult(claimId(claim), run, entryId);
	});
}

function handlePapers(
	target: Target,
	given: string[],
	metadata: (PaperClaim | string)[],
): AddItemResult[] {
	// Other ids never reach scripts
	const ids = given.map(normalizeId).filter(isArxivId);
	const dois = given
		.filter((id) => !isArxivId(normalizeId(id)) && isDoiId(id))
		.map((id) => id.toLowerCase());
	const notRun: AddRun = { outcomes: new Map(), unanswered: "" };
	let arxivRun = notRun;
	// "--" ends the options
	if (ids.length > 0) {
		arxivRun = runAddScript(
			"../scout/arxiv/arxiv.ts",
			["--append", target.file, "--ad-hoc", "--"].concat(ids),
			ids,
			target,
		);
	}
	let doiRun = notRun;
	if (dois.length > 0) {
		doiRun = runAddScript(
			"../scout/proceedings/proceedings.ts",
			["--append", target.file, "--crossref", "--ad-hoc", "--"].concat(dois),
			dois,
			target,
		);
	}
	const items: AddItemResult[] = [];
	const added: string[] = [];
	for (const id of given) {
		const normalized = normalizeId(id);
		if (isArxivId(normalized)) {
			const item = itemResult(id, arxivRun, normalized);
			items.push(item);
			if (item.outcome === "added") {
				added.push(normalized);
			}
		} else if (isDoiId(id)) {
			items.push(itemResult(id, doiRun, id.toLowerCase()));
		} else {
			const kind = id.startsWith("doi:") ? "a DOI" : "an arXiv id";
			items.push({ id: id, outcome: "failed", reason: `not ${kind}` });
		}
	}
	items.push(...handleMetadata(target, metadata));
	// A missing figure is fine
	if (added.length > 0) {
		runScript(
			"../scout/arxiv/figure.ts",
			[target.file].concat(added),
			target.timeoutMs,
		);
	}
	return items;
}

function handleLinks(target: Target, links: JsonObject[]): AddItemResult[] {
	// Links go in a file
	const itemsFile = requestFile(target, "");
	writeFileSync(itemsFile, JSON.stringify(links));
	const places = links.map((_link, k) => `entry ${k + 1}`);
	const run = runAddScript(
		"../digests/digests.ts",
		["add", target.file, itemsFile, "--ad-hoc"],
		places,
		target,
	);
	const items = links.map((link, k) =>
		itemResult(linkId(link, k), run, places[k] ?? ""),
	);
	const added = items.filter((item) => item.outcome === "added");
	// Missing descriptions stay missing
	if (added.length > 0) {
		runScript(
			"../scout/web/describe.ts",
			[target.file].concat(added.map((item) => item.id)),
			target.timeoutMs,
		);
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
		const target: Target = {
			file: file,
			folder: folder,
			requestId: request.id,
			timeoutMs: timeoutMs,
		};
		let items: AddItemResult[];
		if (request.kind === "papers") {
			const payload = request.payload;
			let ids: string[] = [];
			if ("papers" in payload && Array.isArray(payload.papers)) {
				ids = payload.papers.map((id) => String(id));
			}
			items = handlePapers(target, ids, metadataOf(payload));
		} else {
			const payload = request.payload;
			let links: JsonObject[] = [];
			if ("links" in payload && Array.isArray(payload.links)) {
				links = payload.links.filter((link) => isJsonObject(link));
			}
			items = handleLinks(target, links);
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
	const lines = readFileSync(outputFile, "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "");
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
