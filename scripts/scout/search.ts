// Run the scout's search plan
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isArxivId, normalizeId } from "../../shared/arxiv-id.ts";
import { errorCode } from "../../shared/narrow.ts";
import { idsInText, readDigestsText } from "../digests/digests-file.ts";
import { type Fail, failer, REPO } from "../lib/cli.ts";
import {
	daysBefore,
	jakartaToday,
	runDateProblem,
	takeDateOption,
} from "../lib/run-date.ts";
import { arxivRequest, whatHappened } from "./arxiv/api.ts";
import type { Lookup, ReadList, Run } from "./arxiv/search.ts";
import { listLines, lookUpTitles, readCandidates } from "./arxiv/search.ts";
import type { HuggingFacePaper } from "./hugging-face/hugging-face.ts";
import { huggingFacePapers } from "./hugging-face/hugging-face.ts";
import { searchNews } from "./news/news.ts";
import type { ConferenceList, Topic } from "./plan/interests.ts";
import {
	conferenceLists,
	newsPhrases,
	phrasesQuery,
	searchPhrases,
} from "./plan/interests.ts";
import { readKept, writeKept } from "./plan/kept.ts";
import type { Pool, TopicResult } from "./plan/pool.ts";
import {
	addHuggingFaceToPool,
	addListedToPool,
	candidateLines,
	keepScores,
	outputText,
	prunePool,
	readPool,
	writePool,
} from "./plan/pool.ts";
import { splitParts } from "./plan/title-match.ts";
import {
	fillAbstracts,
	keptStrings,
	keptTopic,
	keptTopics,
	SEARCH_DAYS,
	searchTopic,
	topicCandidates,
} from "./plan/topic-search.ts";
import type { ProceedingsAnswer } from "./proceedings/lookup.ts";
import {
	addProceedingsToPool,
	lookUpProceedings,
} from "./proceedings/lookup.ts";
import { matchingPapers, readLists } from "./proceedings/venue-lists.ts";

const fail: Fail = failer("search.ts");

const USAGE =
	'usage: node scripts/scout/search.ts [--date YYYY-MM-DD] <digests file>, or node scripts/scout/search.ts <digests file> --cached, or node scripts/scout/search.ts <digests file> [--query "<phrases>"] [--author "<name>"]';
const OUTPUT_FILE = "output.json";
const INTERESTS_FILE = process.env.INTERESTS_FILE || join(REPO, "interests.md");

const ADHOC_LINES = 25;

function digestIds(file: string): Set<string> {
	let text: string;
	try {
		text = readDigestsText(file);
	} catch (error) {
		fail(`can't read ${file} (${errorCode(error)})`);
	}
	const ids = idsInText(text);
	return new Set([...ids.arxiv, ...ids.other]);
}

async function readHuggingFace(day: string, today: string, run: Run) {
	const kept = readKept("huggingface.json");
	if (kept.day === day && kept.readOn === today && Array.isArray(kept.papers)) {
		return kept.papers as HuggingFacePaper[];
	}
	const days = [];
	for (let back = 6; back >= 0; back--) {
		days.push(daysBefore(day, back));
	}
	const answer = await huggingFacePapers(days, day === today);
	if ("problem" in answer) {
		console.error(`search.ts: Hugging Face ${answer.problem}`);
		run.failed = true;
		return [];
	}
	writeKept("huggingface.json", {
		day: day,
		readOn: today,
		papers: answer.papers,
	});
	return answer.papers;
}

function withoutAccents(name: string) {
	return name.normalize("NFD").replace(/\p{M}/gu, "");
}

function adhocQuery(query: string | null, author: string | null): string {
	let phrases = "";
	if (query !== null) {
		phrases = phrasesQuery(splitParts(query, ","));
	}
	if (author === null) {
		return phrases;
	}
	const name = `au:"${withoutAccents(author.trim())}"`;
	if (query === null) {
		return name;
	}
	return `${name} AND (${phrases})`;
}

async function adhocSearch(
	digestsFile: string,
	query: string | null,
	author: string | null,
): Promise<void> {
	const asked = [];
	if (query !== null) {
		asked.push(`query "${query}"`);
	}
	if (author !== null) {
		asked.push(`author "${author}"`);
	}
	const label = asked.join(", ");
	const read = await readCandidates(
		adhocQuery(query, author),
		"relevance",
		ADHOC_LINES,
		digestIds(digestsFile),
		arxivRequest,
	);
	const answer = read.stoppedBy;
	if (answer !== null) {
		if (answer.status === 400) {
			console.error(`search.ts: arXiv rejected the query (${answer.url})`);
		} else {
			console.error(
				`search.ts: arXiv ${whatHappened(answer, "an arXiv feed")} (${answer.url}); try again in a few minutes`,
			);
		}
		process.exitCode = 1;
		if (read.found === null) {
			return;
		}
	}
	const lines = candidateLines(
		label,
		read.found || 0,
		read.alreadyIn,
		read.unused,
		ADHOC_LINES,
	);
	process.stdout.write(`${lines.join("\n")}\n`);
}

function adhocArgs(args: string[]) {
	let query: string | null = null;
	let author: string | null = null;
	const rest: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) {
			continue;
		}
		if (arg === "--date" || arg.startsWith("--date=")) {
			return null;
		}
		if (arg !== "--query" && arg !== "--author") {
			rest.push(arg);
			continue;
		}
		i += 1;
		const value = args[i];
		if (value === undefined || value.trim() === "") {
			return null;
		}
		if (arg === "--query") {
			if (query !== null || splitParts(value, ",").length === 0) {
				return null;
			}
			query = value;
		} else {
			if (author !== null) {
				return null;
			}
			author = value;
		}
	}
	const digestsFile = rest[0];
	if (rest.length !== 1 || digestsFile === undefined) {
		return null;
	}
	return { digestsFile: digestsFile, query: query, author: author };
}

export function withoutDigested(text: string, inDigests: Set<string>): string {
	const lines = text.split("\n").filter((line) => {
		const match = line.match(/^\d{4}-\d{2}-\d{2} (\S+) /);
		if (match === null) {
			return true;
		}
		const id = match[1] || "";
		if (id.startsWith("doi:") || id.startsWith("url:")) {
			return !inDigests.has(id);
		}
		const paper = normalizeId(id);
		return !(isArxivId(paper) && inDigests.has(paper));
	});
	return lines.join("\n");
}

async function main(args: string[]): Promise<void> {
	const startedAt = Date.now();
	if (args.includes("--query") || args.includes("--author")) {
		const adhoc = adhocArgs(args);
		if (adhoc === null) {
			console.error(USAGE);
			process.exit(1);
		}
		await adhocSearch(adhoc.digestsFile, adhoc.query, adhoc.author);
		return;
	}
	const plan = planRequest(args, startedAt);
	if (plan.cached && printKept(plan.digestsFile, plan.today)) {
		return;
	}
	await runPlan(plan);
}

type Plan = ReturnType<typeof planRequest>;

function planRequest(args: string[], startedAt: number) {
	let runStart = startedAt;
	const cached = args.includes("--cached");
	const plain = args.filter((arg) => arg !== "--cached");
	const parsed = takeDateOption(plain);
	let digestsFile: string | undefined;
	if (parsed !== null && parsed.rest.length === 1) {
		digestsFile = parsed.rest[0];
	}
	if (
		parsed === null ||
		digestsFile === undefined ||
		(cached && parsed.date !== null)
	) {
		console.error(USAGE);
		process.exit(1);
	}
	const today = jakartaToday();
	const date = parsed.date;
	let day = today;
	if (date !== null) {
		const problem = runDateProblem(date, today);
		if (problem !== null) {
			fail(problem);
		}
		day = date;
		runStart = Date.parse(`${date}T08:30:00+07:00`);
	}
	return {
		cached: cached,
		digestsFile: digestsFile,
		today: today,
		day: day,
		date: date,
		runStart: runStart,
	};
}

function printKept(digestsFile: string, today: string): boolean {
	const kept = readKept(OUTPUT_FILE);
	const results = keptTopics(kept.topics);
	const rest = keptStrings(kept.rest);
	const venues = keptStrings(kept.venues);
	if (
		kept.day === today &&
		results !== null &&
		rest !== null &&
		venues !== null
	) {
		console.error(`search.ts: printed from the run kept at ${kept.at}`);
		if (kept.failed === true) {
			console.error(
				"search.ts: the kept run named a failure; see the fill step's log",
			);
			process.exitCode = 1;
		}
		const pool = readPool();
		for (const result of results) {
			topicCandidates(result, pool, today, venues);
		}
		process.stdout.write(
			withoutDigested(outputText(results, rest), digestIds(digestsFile)),
		);
		return true;
	}
	return false;
}

function readInterests() {
	let markdown: string;
	try {
		markdown = readFileSync(INTERESTS_FILE, "utf8");
	} catch (error) {
		fail(`can't read ${INTERESTS_FILE} (${errorCode(error)})`);
	}
	const topics = searchPhrases(markdown);
	if (topics === null) {
		fail(`${INTERESTS_FILE} has no "Search phrases" section`);
	}
	if (topics.length === 0) {
		fail('the "Search phrases" section in interests.md has no topic lines');
	}
	return { markdown: markdown, topics: topics };
}

function listsOnTime(markdown: string, date: string | null) {
	const lists: ConferenceList[] = [];
	const notYetOut: string[] = [];
	for (const list of conferenceLists(markdown)) {
		if (date !== null && list.published !== null && list.published > date) {
			notYetOut.push(
				`${list.venue} list published on ${list.published}, after ${date}: left out`,
			);
		} else {
			lists.push(list);
		}
	}
	return { lists: lists, notYetOut: notYetOut };
}

async function searchTopics(
	topics: Topic[],
	day: string,
	inDigests: Set<string>,
) {
	const start = daysBefore(day, SEARCH_DAYS).replaceAll("-", "");
	const end = day.replaceAll("-", "");

	const run: Run = { failed: false, arxivStopped: false };
	const pool = readPool();
	const scores = readKept("scores.json");
	const scoresBefore = JSON.stringify(scores);
	keepScores(pool, inDigests, scores);
	if (JSON.stringify(scores) !== scoresBefore) {
		writeKept("scores.json", scores);
	}
	prunePool(pool, inDigests, day);
	const results: TopicResult[] = [];
	for (const topic of topics) {
		results.push(
			// biome-ignore lint/performance/noAwaitInLoops: arXiv asks for one request at a time; each topic's search waits for the one before
			await searchTopic(topic, start, end, day, inDigests, pool, run),
		);
	}
	return { run: run, pool: pool, results: results };
}

type Listed = {
	read: ReadList[];
	lookups: Record<string, Lookup>;
	waiting: Set<string>;
};

async function addListsToPool(
	lists: ConferenceList[],
	topics: Topic[],
	pool: Pool,
	inDigests: Set<string>,
	plan: Plan,
	run: Run,
): Promise<Listed> {
	const { day, today } = plan;
	const keptLists = readKept("lists.json");
	const read = await readLists(lists, keptLists, today, run);
	if (lists.length > 0) {
		writeKept("lists.json", keptLists);
	}
	for (const list of read) {
		list.matching = matchingPapers(list.titles, topics);
	}
	const lookups = readKept("lookups.json") as Record<string, Lookup>;
	const lookedUp = await lookUpTitles(read, lookups, today, run);
	await fillAbstracts(lookups, run);
	writeKept("lookups.json", lookups);
	const keptProceedings = readKept("proceedings.json") as Record<
		string,
		ProceedingsAnswer
	>;
	if (await lookUpProceedings(read, lookups, keptProceedings, today, run)) {
		writeKept("proceedings.json", keptProceedings);
	}
	addListedToPool(pool, read, lookups, topics, inDigests, day);
	addProceedingsToPool(pool, read, keptProceedings, topics, inDigests, day);
	addHuggingFaceToPool(
		pool,
		await readHuggingFace(day, today, run),
		inDigests,
		day,
	);
	return { read: read, lookups: lookups, waiting: lookedUp.waiting };
}

async function listAndNewsLines(
	listed: Listed,
	notYetOut: string[],
	interests: { markdown: string; topics: Topic[] },
	inDigests: Set<string>,
	plan: Plan,
	run: Run,
) {
	const output: string[] = [];
	for (const line of notYetOut) {
		output.push(line);
	}
	for (const list of listed.read) {
		for (const line of listLines(
			list,
			listed.lookups,
			listed.waiting,
			inDigests,
			run,
		)) {
			output.push(line);
		}
	}
	output.push(`titles still to look up: ${listed.waiting.size}`);

	const news = newsPhrases(interests.markdown) || [];
	for (const topic of interests.topics) {
		const own = news.find((entry) => entry.topic === topic.topic);
		for (const line of await searchNews(
			topic,
			own,
			plan.runStart,
			plan.date,
			run,
		)) {
			output.push(line);
		}
	}
	return output;
}

function printPlan(
	results: TopicResult[],
	output: string[],
	venues: string[],
	plan: Plan,
	run: Run,
) {
	const text = outputText(results, output);
	process.stdout.write(text);
	if (plan.date === null) {
		writeKept(OUTPUT_FILE, {
			day: plan.today,
			at: new Date().toISOString(),
			text: text,
			failed: run.failed,
			topics: results.map(keptTopic),
			rest: output,
			venues: venues,
		});
	}
	// exitCode lets output finish
	if (run.failed) {
		process.exitCode = 1;
	}
}

async function runPlan(plan: Plan) {
	const interests = readInterests();
	const { lists, notYetOut } = listsOnTime(interests.markdown, plan.date);
	const inDigests = digestIds(plan.digestsFile);
	const { run, pool, results } = await searchTopics(
		interests.topics,
		plan.day,
		inDigests,
	);
	const listed = await addListsToPool(
		lists,
		interests.topics,
		pool,
		inDigests,
		plan,
		run,
	);
	const venues = lists.map((list) => list.venue);
	for (const result of results) {
		topicCandidates(result, pool, plan.day, venues);
	}
	writePool(pool);
	const output = await listAndNewsLines(
		listed,
		notYetOut,
		interests,
		inDigests,
		plan,
		run,
	);
	printPlan(results, output, venues, plan, run);
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
