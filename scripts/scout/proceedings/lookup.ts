import { setTimeout as pause } from "node:timers/promises";
import type { Lookup, ReadList, Run } from "../arxiv/search.ts";
import {
	daysBetween,
	NOT_ON_ARXIV_KEPT_DAYS,
	notOnArxiv,
} from "../arxiv/search.ts";
import type { Topic } from "../plan/interests.ts";
import type { Pool } from "../plan/pool.ts";
import { topicsOf } from "../plan/pool.ts";
import { normaliseTitle, titlesMatch } from "../plan/title-match.ts";
import type { IndexPaper, ProceedingsPaper, ProceedingsSite } from "./sites.ts";
import {
	indexPapers,
	ojsIssues,
	pagePaper,
	paperId,
	proceedingsOf,
} from "./sites.ts";
import { download, downloadProblem } from "./venue-lists.ts";

const PROCEEDINGS_PAGES_PER_RUN = 30;
const PROCEEDINGS_PAUSE_MS = Number(process.env.PROCEEDINGS_PAUSE_MS || 1000);

export type ProceedingsAnswer = {
	paper: ProceedingsPaper | null;
	checked: string;
};

function proceedingsDue(
	names: string[],
	kept: Record<string, ProceedingsAnswer>,
	today: string,
) {
	const answer = kept[normaliseTitle(names[0] || "")];
	if (answer === undefined) {
		return true;
	}
	if (answer.paper !== null) {
		return false;
	}
	const age = daysBetween(answer.checked, today);
	return Number.isNaN(age) || age > NOT_ON_ARXIV_KEPT_DAYS;
}

type ProceedingsRun = { asked: boolean; pages: number };

async function proceedingsPage(url: string, visits: ProceedingsRun) {
	if (visits.asked) {
		await pause(PROCEEDINGS_PAUSE_MS);
	}
	visits.asked = true;
	return download(url, {});
}

async function readIndex(
	site: ProceedingsSite,
	visits: ProceedingsRun,
	run: Run,
): Promise<IndexPaper[] | null> {
	let pages: string[] = [];
	let format = site.format;
	if (site.format === "ojs") {
		const archiveUrl = site.indexUrls[0] || "";
		const archive = await proceedingsPage(archiveUrl, visits);
		if (archive.status === 404) {
			return [];
		}
		if (!archive.ok) {
			console.error(
				`search.ts: ${site.note} proceedings (${archiveUrl}) ${downloadProblem(archive)}`,
			);
			run.failed = true;
			return null;
		}
		pages = ojsIssues(archive.body, archiveUrl, site.issueLabel || "");
		format = "ojs";
	} else {
		pages = site.indexUrls;
	}
	const papers: IndexPaper[] = [];
	for (const url of pages) {
		// biome-ignore lint/performance/noAwaitInLoops: one request at a time to a conference site, each after a pause
		const answer = await proceedingsPage(url, visits);
		if (answer.status === 404) {
			continue;
		}
		if (!answer.ok) {
			console.error(
				`search.ts: ${site.note} proceedings (${url}) ${downloadProblem(answer)}`,
			);
			run.failed = true;
			return null;
		}
		for (const paper of indexPapers(format, answer.body, url)) {
			papers.push(paper);
		}
	}
	return papers;
}

export async function lookUpProceedings(
	read: ReadList[],
	lookups: Record<string, Lookup>,
	kept: Record<string, ProceedingsAnswer>,
	today: string,
	run: Run,
): Promise<boolean> {
	const visits: ProceedingsRun = { asked: false, pages: 0 };
	const indexes = new Map<string, IndexPaper[] | null>();
	let changed = false;
	for (const list of read) {
		const site = proceedingsOf(list.venue, list.url);
		if (site === null) {
			continue;
		}
		const due = list.matching.filter(
			(names) =>
				notOnArxiv(names, lookups) && proceedingsDue(names, kept, today),
		);
		if (due.length === 0) {
			continue;
		}
		const siteKey = site.indexUrls.join(" ");
		if (!indexes.has(siteKey)) {
			// biome-ignore lint/performance/noAwaitInLoops: one conference site at a time, each request after a pause
			indexes.set(siteKey, await readIndex(site, visits, run));
		}
		const index = indexes.get(siteKey);
		if (index === undefined || index === null || index.length === 0) {
			continue;
		}
		for (const names of due) {
			if (visits.pages >= PROCEEDINGS_PAGES_PER_RUN) {
				break;
			}
			const key = normaliseTitle(names[0] || "");
			const found = index.find((paper) =>
				names.some(
					(name) =>
						normaliseTitle(name) === normaliseTitle(paper.title) ||
						titlesMatch(name, paper.title),
				),
			);
			if (found === undefined) {
				kept[key] = { paper: null, checked: today };
				changed = true;
				continue;
			}
			visits.pages += 1;
			// biome-ignore lint/performance/noAwaitInLoops: one paper page at a time, each after a pause
			const answer = await proceedingsPage(found.url, visits);
			if (!answer.ok) {
				console.error(
					`search.ts: ${site.note} paper page (${found.url}) ${downloadProblem(answer)}`,
				);
				run.failed = true;
				continue;
			}
			const page = pagePaper(answer.body, found.url);
			if (page === null) {
				console.error(
					`search.ts: no paper on the ${site.note} page ${found.url}`,
				);
				run.failed = true;
				continue;
			}
			kept[key] = {
				paper: {
					id: paperId(page, found.url),
					title: page.title,
					authors: page.authors,
					published: page.published,
					abstract: page.abstract,
					url: found.url,
					pdf: page.pdf,
					source: site.source,
					note: site.note,
					venueSource: list.url,
				},
				checked: today,
			};
			changed = true;
		}
	}
	return changed;
}

export function addProceedingsToPool(
	pool: Pool,
	lists: ReadList[],
	kept: Record<string, ProceedingsAnswer>,
	topics: Topic[],
	inDigests: Set<string>,
	day: string,
): void {
	for (const list of lists) {
		for (const names of list.matching) {
			const answer = kept[normaliseTitle(names[0] || "")];
			if (answer === undefined || answer.paper === null) {
				continue;
			}
			const paper = answer.paper;
			if (inDigests.has(paper.id)) {
				continue;
			}
			const known = pool[paper.id];
			let paperTopics = topicsOf(names, topics);
			let firstSeen = day;
			if (known !== undefined) {
				paperTopics = known.topics.concat(
					paperTopics.filter((topic) => !known.topics.includes(topic)),
				);
				if (known.firstSeen < day) {
					firstSeen = known.firstSeen;
				}
			}
			pool[paper.id] = Object.assign({}, known, {
				id: paper.id,
				title: paper.title,
				abstract: paper.abstract,
				authors: paper.authors,
				published: paper.published,
				note: paper.note,
				topics: paperTopics,
				firstSeen: firstSeen,
				listed: list.venue,
			});
		}
	}
}
