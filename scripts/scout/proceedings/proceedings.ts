// Append proceedings papers to digests
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { errorCode, isJsonObject } from "../../../shared/narrow.ts";
import { appendDigestLine, idsInText } from "../../digests/digests-file.ts";
import {
	reportAdded,
	reportAlreadyThere,
	reportFailed,
	reportingFailer,
} from "../../lib/add-outcomes.ts";
import { cacheFolder, type Fail } from "../../lib/cli.ts";
import { runDay, takeDateOption } from "../../lib/run-date.ts";
import { MARK_OPTIONS, readMarks } from "../marks.ts";
import {
	crossrefPaper,
	type ProceedingsPaper,
	proceedingsEntry,
	publishedAfter,
} from "./sites.ts";

const fail: Fail = reportingFailer("proceedings.ts");

const USAGE =
	"usage: node scripts/scout/proceedings/proceedings.ts --append <digests file> [--date YYYY-MM-DD] [--crossref] " +
	"[--pick surprise --pick-source <url>] <id> [<id> ...]";

const CACHE = cacheFolder();

function keptPapers(): Map<string, ProceedingsPaper> {
	const papers = new Map<string, ProceedingsPaper>();
	const file = join(CACHE, "proceedings.json");
	if (!existsSync(file)) {
		return papers;
	}
	let kept: unknown;
	try {
		kept = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		fail(`${file} doesn't load`);
	}
	if (!isJsonObject(kept)) {
		fail(`${file} doesn't load`);
	}
	for (const answer of Object.values(kept)) {
		if (isJsonObject(answer) && isJsonObject(answer.paper)) {
			const paper = answer.paper as ProceedingsPaper;
			papers.set(paper.id, paper);
		}
	}
	return papers;
}

function readOptions(args: string[]) {
	try {
		return parseArgs({
			args: args,
			options: {
				crossref: { type: "boolean" },
				...MARK_OPTIONS,
			},
			allowPositionals: true,
			strict: true,
		});
	} catch {
		return null;
	}
}

function reportProblem(problem: string, ids: string[]) {
	if (ids.length > 0) {
		console.error(`proceedings.ts: ${problem}: ${ids.join(", ")}`);
		reportFailed(ids, problem);
		process.exitCode = 1;
	}
}

async function crossrefEntries(ids: string[], day: string) {
	const entries: Record<string, unknown>[] = [];
	const notFound: string[] = [];
	const incomplete: string[] = [];
	for (const id of ids) {
		// biome-ignore lint/performance/noAwaitInLoops: one request at a time keeps Crossref's service light
		const answer = await crossrefPaper(id.slice("doi:".length));
		if ("problem" in answer) {
			reportProblem(`Crossref ${answer.problem}`, [id]);
		} else if ("missing" in answer && answer.missing === "not found") {
			notFound.push(id);
		} else if ("missing" in answer) {
			incomplete.push(id);
		} else if (
			answer.published !== null &&
			publishedAfter(answer.published, day)
		) {
			const problem = `${id} was published on ${answer.published}, after ${day}`;
			console.error(`proceedings.ts: ${problem}`);
			reportFailed([id], problem);
			process.exitCode = 1;
		} else {
			entries.push(answer.entry);
		}
	}
	reportProblem("not found on Crossref", notFound);
	reportProblem(
		"incomplete on Crossref, missing its title or authors",
		incomplete,
	);
	return entries;
}

async function main(args: string[]): Promise<void> {
	const request = readRequest(args);
	const entries = await entriesToAppend(request);
	if (entries.length === 0) {
		fail("no papers left to write");
	}
	appendEntries(request, entries);
}

type Request = ReturnType<typeof readRequest>;

function readRequest(args: string[]) {
	const parsed = takeDateOption(args);
	if (parsed === null || parsed.rest[0] !== "--append") {
		fail(USAGE);
	}
	const file = parsed.rest[1];
	const options = readOptions(parsed.rest.slice(2));
	if (file === undefined || options === null) {
		fail(USAGE);
	}
	const crossref = options.values.crossref === true;
	const marks = readMarks(options.values, fail);
	// DOIs are case-insensitive
	let ids = [...new Set(options.positionals)];
	if (crossref) {
		ids = [...new Set(ids.map((id) => id.toLowerCase()))];
		const notDoi = ids.filter((id) => !/^doi:10\.\S+\/\S+$/.test(id));
		if (notDoi.length > 0) {
			fail(`--crossref takes only "doi:<doi>" ids, got ${notDoi.join(", ")}`);
		}
	}
	if (ids.length === 0) {
		fail(USAGE);
	}
	return {
		file: file,
		day: runDay(parsed.date, fail),
		crossref: crossref,
		marks: marks,
		ids: ids,
	};
}

async function entriesToAppend(request: Request) {
	const { file, day, crossref, ids } = request;
	let existing = new Set<string>();
	if (existsSync(file)) {
		existing = idsInText(readFileSync(file, "utf8")).other;
	}
	if (crossref) {
		existing = new Set([...existing].map((id) => id.toLowerCase()));
	}
	const already = ids.filter((id) => existing.has(id));
	if (already.length > 0) {
		console.error(
			`proceedings.ts: already in ${file}, skipped: ${already.join(", ")}`,
		);
		reportAlreadyThere(already);
	}
	const wanted = ids.filter((id) => !existing.has(id));

	let entries: Record<string, unknown>[] = [];
	if (crossref) {
		entries = await crossrefEntries(wanted, day);
	} else {
		const kept = keptPapers();
		reportProblem(
			"not found in the proceedings search.ts read",
			wanted.filter((id) => !kept.has(id)),
		);
		for (const id of wanted) {
			const paper = kept.get(id);
			if (paper !== undefined) {
				entries.push(proceedingsEntry(paper));
			}
		}
	}
	return entries;
}

function appendEntries(request: Request, entries: Record<string, unknown>[]) {
	const { file, day, marks } = request;
	// Marks follow the paper's fields
	for (const entry of entries) {
		Object.assign(entry, marks);
	}

	try {
		appendDigestLine(file, day, entries);
	} catch (error) {
		fail(`can't append to ${file} (${errorCode(error)})`);
	}
	reportAdded(entries.map((entry) => String(entry.id)));
	for (const entry of entries) {
		console.log(`appended ${entry.id} ${entry.title}`);
	}
	let count = `${entries.length} papers`;
	if (entries.length === 1) {
		count = "1 paper";
	}
	console.log(`appended ${count} to ${file}`);
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
