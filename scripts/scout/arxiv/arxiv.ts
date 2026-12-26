// Fetch arXiv papers by id
import {
	accessSync,
	constants,
	existsSync,
	readFileSync,
	statSync,
} from "node:fs";
import { dirname } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { isArxivId, normalizeId } from "../../../shared/arxiv-id.ts";
import { cleanEntry } from "../../../shared/clean-text.ts";
import { FIELD_CAPS } from "../../../shared/entry-checks.ts";
import { errorCode } from "../../../shared/narrow.ts";
import { cutAtWord } from "../../../shared/text.ts";
import {
	appendDigestLine,
	digestLine,
	idsInText,
} from "../../digests/digests-file.ts";
import {
	reportAdded,
	reportAlreadyThere,
	reportFailed,
	reportingFailer,
} from "../../lib/add-outcomes.ts";
import type { Fail } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { jakartaToday, runDay } from "../../lib/run-date.ts";
import { checkPick, MARK_OPTIONS } from "../marks.ts";
import {
	ARXIV_PAUSE_MS,
	type ArxivResponse,
	apiFailed,
	arxivRequest,
	field,
	OAI,
	oaiError,
	type Paper,
	parseFeed,
	parseOaiRecord,
	rejectedId,
	text,
	whatHappened,
} from "./api.ts";

const fail: Fail = reportingFailer("arxiv.ts");

const API = process.env.ARXIV_API || CONSTANTS.arxivApi;
const USAGE =
	"usage: node scripts/scout/arxiv/arxiv.ts [--append <file>] [--date YYYY-MM-DD] [--pick surprise [--pick-source <url>]] " +
	"[--venue <venue> --venue-source <url>] <id> [<id> ...]";
const OPTIONS = {
	append: { type: "string" },
	date: { type: "string" },
	venue: { type: "string" },
	"venue-source": { type: "string" },
	...MARK_OPTIONS,
} satisfies ParseArgsOptionsConfig;

type OaiFailure = { id: string; url: string; what: string; lasting: boolean };

type Options = {
	file: string | null;
	date: string | null;
	pick: string | null;
	pickSource: string | null;
	venue: string | null;
	venueSource: string | null;
	adHoc: boolean;
	ids: string[];
};

function printProblem(problem: string, ids: string[]) {
	if (ids.length > 0) {
		console.error(`arxiv.ts: ${problem}: ${ids.join(", ")}`);
	}
}

function reportProblem(problem: string, ids: string[]) {
	printProblem(problem, ids);
	reportFailed(ids, problem);
}

function checkWebAddress(option: string, value: string) {
	const hasWebScheme =
		value.startsWith("http://") || value.startsWith("https://");
	// canParse rejects hostless addresses
	if (!hasWebScheme || !URL.canParse(value)) {
		fail(`${option} must be an http or https URL, got "${value}"`);
	}
}

function parseStrictly(args: string[]) {
	try {
		return parseArgs({
			args: args,
			options: OPTIONS,
			allowPositionals: true,
			strict: true,
		});
	} catch (error) {
		// Normalise Node's error message
		if (!(error instanceof Error)) {
			throw error;
		}
		const reason = error.message.replace(/\s+/g, " ").trim().replace(/\.$/, "");
		fail(`${reason}. ${USAGE}`);
	}
}

function checkOptionNames(args: string[]) {
	// Loose parse lists every option
	const loose = parseArgs({
		args: args,
		options: OPTIONS,
		allowPositionals: true,
		strict: false,
		tokens: true,
	});
	for (const token of loose.tokens) {
		if (token.kind === "option" && !Object.hasOwn(OPTIONS, token.name)) {
			fail(`unknown option "${token.rawName}". ${USAGE}`);
		}
	}
	// Last repeat would replace first
	const seen = new Set<string>();
	for (const token of loose.tokens) {
		if (token.kind !== "option") continue;
		if (seen.has(token.name)) {
			fail(`"--${token.name}" is given more than once. ${USAGE}`);
		}
		seen.add(token.name);
	}
}

function readOptions(args: string[]) {
	checkOptionNames(args);
	const parsed = parseStrictly(args);

	const values = parsed.values;
	const options: Options = {
		file: null,
		date: null,
		pick: null,
		pickSource: null,
		venue: null,
		venueSource: null,
		adHoc: values["ad-hoc"] === true,
		ids: parsed.positionals,
	};
	if (values.append !== undefined) {
		if (values.append === "") {
			fail(`--append needs a file. ${USAGE}`);
		}
		// Forgotten file would swallow id
		if (isArxivId(normalizeId(values.append)) && !existsSync(values.append)) {
			fail(
				`--append needs a file, but got "${values.append}", which looks like an arXiv id. ${USAGE}`,
			);
		}
		options.file = values.append;
	}
	if (values.date !== undefined) {
		if (values.date === "") {
			fail(`--date needs a date. ${USAGE}`);
		}
		options.date = runDay(values.date, fail);
	}
	checkPick(values.pick, fail);
	options.pick = values.pick ?? null;

	const venue = values.venue;
	const venueSource = values["venue-source"];
	const hasVenue = venue !== undefined;
	const hasVenueSource = venueSource !== undefined;
	if (hasVenue !== hasVenueSource) {
		fail("--venue and --venue-source go together");
	}
	if (hasVenue && venue.trim() === "") {
		fail("--venue needs a venue name");
	}
	if (hasVenueSource) {
		checkWebAddress("--venue-source", venueSource);
	}
	if (values["pick-source"] !== undefined) {
		checkWebAddress("--pick-source", values["pick-source"]);
		if (options.pick !== "surprise") {
			fail("--pick-source needs --pick surprise");
		}
		options.pickSource = values["pick-source"];
	}
	if (hasVenue && hasVenueSource) {
		options.venue = venue;
		options.venueSource = venueSource;
	}
	return options;
}

async function fetchFromOai(ids: string[]) {
	const result: {
		papers: Paper[];
		notFound: string[];
		rejected: string[];
		failed: OaiFailure[];
	} = { papers: [], notFound: [], rejected: [], failed: [] };
	for (const id of ids) {
		const formats: Record<string, string> = {};
		const urls: Record<string, string> = {};
		for (const format of ["arXiv", "arXivRaw"]) {
			// biome-ignore lint/performance/noAwaitInLoops: arXiv asks for spaced-out requests; arxivRequest waits between them, so they go one at a time
			const answer = await arxivRequest(
				`${OAI}?verb=GetRecord&metadataPrefix=${format}&identifier=oai:arXiv.org:${id}`,
			);
			let error = null;
			if (answer.ok) {
				error = oaiError(answer.body);
			}
			if (error !== null && error.code === "idDoesNotExist") {
				if (error.reason.includes("Invalid arXiv_id structure")) {
					result.rejected.push(id);
				} else {
					result.notFound.push(id);
				}
				break;
			}
			if (error !== null) {
				result.failed.push({
					id: id,
					url: answer.url,
					what: `answered with error ${error.code} "${error.reason}"`,
					lasting: true,
				});
				break;
			}
			if (!answer.ok || !answer.body.includes("<record>")) {
				result.failed.push({
					id: id,
					url: answer.url,
					what: whatHappened(answer, "an OAI-PMH record"),
					lasting: false,
				});
				break;
			}
			formats[format] = answer.body;
			urls[format] = answer.url;
		}
		if (formats.arXiv && formats.arXivRaw) {
			const paper = parseOaiRecord(formats.arXiv, formats.arXivRaw, id);
			if (paper.published === "") {
				result.failed.push({
					id: id,
					url: urls.arXivRaw as string,
					what: "gave a record without a readable first-version date",
					lasting: true,
				});
			} else {
				result.papers.push(paper);
			}
		}
	}
	return result;
}

function checkAppendTarget(file: string) {
	const folder = dirname(file);
	if (!existsSync(folder)) {
		fail(`can't append to ${file}: its folder does not exist`);
	}
	if (!statSync(folder).isDirectory()) {
		fail(`can't append to ${file}: its folder is not a folder`);
	}
	if (existsSync(file) && statSync(file).isDirectory()) {
		fail(`can't append to ${file}: it is a folder`);
	}
	try {
		if (existsSync(file)) {
			accessSync(file, constants.R_OK | constants.W_OK);
		} else {
			accessSync(folder, constants.W_OK);
		}
	} catch (error) {
		fail(`can't append to ${file}: it can't be written (${errorCode(error)})`);
	}
}

function missingField(paper: Paper | undefined) {
	if (!paper) {
		return null;
	}
	if (paper.title.trim() === "") {
		return "title";
	}
	if (
		paper.authors.length === 0 ||
		paper.authors.some((name) => name.trim() === "")
	) {
		return "authors";
	}
	if (!/^\d{4}-\d{2}-\d{2}$/.test(paper.published)) {
		return "date";
	}
	return null;
}

function papersCount(count: number) {
	if (count === 1) {
		return "1 paper";
	}
	return `${count} papers`;
}

function idsToAsk(options: Options) {
	const wanted: string[] = [];
	for (const raw of options.ids) {
		const id = normalizeId(raw);
		if (!wanted.includes(id)) {
			wanted.push(id);
		}
	}
	if (wanted.length === 0) {
		fail(USAGE);
	}

	const malformed = wanted.filter((id) => !isArxivId(id));
	reportProblem(
		"not an arXiv id",
		malformed.map((id) => id || '""'),
	);
	let toFetch = wanted.filter((id) => isArxivId(id));

	if (options.file && existsSync(options.file)) {
		const existing = idsInText(readFileSync(options.file, "utf8")).arxiv;
		const already = toFetch.filter((id) => existing.has(id));
		printProblem(`already in ${options.file}, skipped`, already);
		reportAlreadyThere(already);
		toFetch = toFetch.filter((id) => !existing.has(id));
	}
	return { malformed: malformed, toFetch: toFetch };
}

type Fetched = {
	toFetch: string[];
	papers: Paper[];
	missing: string[];
	rejected: string[];
	notFetched: OaiFailure[];
};

async function fetchPapers(ids: string[]): Promise<Fetched> {
	let toFetch = ids;
	const rejected: string[] = [];
	let papers: Paper[] = [];
	let missing: string[] = [];
	let notFetched: OaiFailure[] = [];
	while (toFetch.length > 0) {
		// biome-ignore lint/performance/noAwaitInLoops: each retry asks again without the ids arXiv rejected in the answer before
		const answer = await arxivRequest(
			`${API}?id_list=${toFetch.join(",")}&max_results=${toFetch.length}`,
		);
		if (apiFailed(answer)) {
			const seconds = (toFetch.length * 2 * ARXIV_PAUSE_MS) / 1000;
			console.error(
				`arxiv.ts: arXiv API ${whatHappened(answer, "an arXiv feed")} (${answer.url}); ` +
					`fetching ${papersCount(toFetch.length)} from OAI-PMH instead, about ${seconds} s`,
			);
			const fromOai = await fetchFromOai(toFetch);
			papers = fromOai.papers;
			missing = fromOai.notFound;
			reportProblem("rejected by arXiv", fromOai.rejected);
			rejected.push(...fromOai.rejected);
			notFetched = fromOai.failed;
			break;
		}
		if (answer.ok) {
			papers = parseFeed(answer.body);
			// Missing ids return no entry
			const found = new Set(papers.map((paper) => paper.id));
			missing = toFetch.filter((id) => !found.has(`arxiv:${id}`));
			break;
		}
		const response = answer as ArxivResponse;
		const badId = rejectedId(response.body);
		if (response.status !== 400 || badId === null || !toFetch.includes(badId)) {
			let message = `arXiv API answered HTTP ${response.status} for ${response.url}`;
			const arxivSays = text(field(response.body, "summary"));
			if (arxivSays) {
				message += `: ${arxivSays}`;
			}
			fail(message);
		}
		reportProblem("rejected by arXiv", [badId]);
		rejected.push(badId);
		toFetch = toFetch.filter((id) => id !== badId);
	}
	return {
		toFetch: toFetch,
		papers: papers,
		missing: missing,
		rejected: rejected,
		notFetched: notFetched,
	};
}

function nextStep(lasting: boolean, ids: string[], appending: boolean) {
	if (lasting) {
		const pages = ids.map((id) => `https://arxiv.org/abs/${id}`).join(", ");
		return `asking again won't help; check ${pages}`;
	}
	if (appending) {
		return "arXiv is overloaded or unreachable; run the same command again later; ids already in the file are skipped";
	}
	return "arXiv is overloaded or unreachable; run the same command again later";
}

function notFetchedLine(
	what: string,
	group: OaiFailure[],
	nothingWritten: boolean,
	appending: boolean,
) {
	let written = "printed";
	if (appending) {
		written = "appended";
	}
	const ids = group.map((failure) => failure.id);
	const named = group
		.map((failure) => `${failure.id} (${failure.url})`)
		.join(", ");
	let lasting = false;
	const first = group[0];
	if (first !== undefined) {
		lasting = first.lasting;
	}
	let rest: string;
	if (nothingWritten) {
		rest = `Nothing was ${written}: ${nextStep(lasting, ids, appending)}.`;
	} else {
		let step = "run the same command again later for these ids";
		if (lasting) {
			step = nextStep(true, ids, appending);
		}
		rest = `The other papers were ${written}; ${step}.`;
	}
	return `arxiv.ts: not fetched because OAI-PMH ${what}: ${named}. ${rest}`;
}

// Restore the order asked for
function entriesToWrite(fetched: Fetched, options: Options) {
	const byId = new Map<string, Paper>(
		fetched.papers.map((paper) => [paper.id, paper]),
	);
	const entries: Paper[] = [];
	const incomplete: string[] = [];
	const tooNew: string[] = [];
	for (const id of fetched.toFetch) {
		const paper = byId.get(`arxiv:${id}`);
		const gap = missingField(paper);
		if (gap) {
			reportProblem(`incomplete on arXiv, missing its ${gap}`, [id]);
			incomplete.push(id);
		} else if (
			paper &&
			options.date !== null &&
			paper.published > options.date
		) {
			const problem = `arxiv:${id} was first submitted on ${paper.published}, after ${options.date}`;
			console.error(`arxiv.ts: ${problem}`);
			reportFailed([id], problem);
			tooNew.push(id);
		} else if (paper) {
			addOutsideFacts(paper, options);
			entries.push(paper);
		}
	}
	return { entries: entries, incomplete: incomplete, tooNew: tooNew };
}

// Outside facts follow arXiv's fields
function addOutsideFacts(paper: Paper, options: Options) {
	if (options.pick) {
		paper.pick = options.pick;
	}
	if (options.pickSource) {
		paper.pick_source = options.pickSource;
	}
	if (options.venue) {
		paper.venue = cutAtWord(options.venue, FIELD_CAPS.venue);
		paper.venue_source = options.venueSource as string;
	}
	if (options.adHoc) {
		paper.ad_hoc = true;
	}
}

function writeEntries(options: Options, day: string, entries: Paper[]) {
	if (options.file) {
		try {
			appendDigestLine(options.file, day, entries);
		} catch (error) {
			fail(
				`can't append to ${options.file} (${errorCode(error)}): the papers were fetched but not written; ` +
					"fix the path and run the same command again",
			);
		}
		reportAdded(entries.map((entry) => normalizeId(entry.id)));
		for (const entry of entries) {
			console.log(`appended ${entry.id} ${entry.title}`);
		}
		console.log(`appended ${papersCount(entries.length)} to ${options.file}`);
	} else {
		process.stdout.write(`${digestLine(day, entries.map(cleanEntry))}\n`);
	}
}

async function main(args: string[]) {
	const options = readOptions(args);

	if (options.file) {
		checkAppendTarget(options.file);
	}
	const asked = idsToAsk(options);
	const fetched = await fetchPapers(asked.toFetch);
	reportProblem("not found on arXiv", fetched.missing);
	for (const { id, what } of fetched.notFetched) {
		reportFailed([id], `not fetched: OAI-PMH ${what}`);
	}

	const failures = Map.groupBy(fetched.notFetched, (failure) => failure.what);
	const appending = options.file !== null;
	const day = options.date || jakartaToday();
	const checked = entriesToWrite(fetched, options);

	if (checked.entries.length === 0) {
		if (failures.size === 0) {
			fail("no papers left to write");
		}
		for (const [what, group] of failures) {
			console.error(notFetchedLine(what, group, true, appending));
		}
		process.exitCode = 1; // exit() could cut off output
		return;
	}
	writeEntries(options, day, checked.entries);

	for (const [what, group] of failures) {
		console.error(notFetchedLine(what, group, false, appending));
	}

	if (
		asked.malformed.length > 0 ||
		fetched.rejected.length > 0 ||
		fetched.missing.length > 0 ||
		fetched.notFetched.length > 0 ||
		checked.incomplete.length > 0 ||
		checked.tooNew.length > 0
	) {
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
