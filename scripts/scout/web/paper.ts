// Append a non-arXiv paper
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { entryProblems } from "../../../shared/entry-checks.ts";
import { errorCode } from "../../../shared/narrow.ts";
import {
	arxivPaperOf,
	type PaperClaim,
	type PublishedClaim,
	paperClaimOf,
} from "../../../shared/paper-claim.ts";
import {
	appendDigestLine,
	idsInText,
	readDigestsText,
} from "../../digests/digests-file.ts";
import { type Fail, failer } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { htmlToText } from "../../lib/html.ts";
import { request } from "../../lib/http.ts";
import { FetchRefused, publicAddress } from "../../lib/public-address.ts";
import {
	jakartaToday,
	runDateProblem,
	takeDateOption,
} from "../../lib/run-date.ts";
import { normaliseTitle } from "../plan/title-match.ts";
import {
	type CrossrefAnswer,
	citationPdf,
	crossrefPaper,
	metaTags,
	pagePaper,
	proceedingsEntry,
	siteOf,
} from "../proceedings/sites.ts";

const fail: Fail = failer("paper.ts");

const USAGE =
	"usage: node scripts/scout/web/paper.ts --append <digests file> [--date YYYY-MM-DD] " +
	"[--pick surprise --pick-source <url>] <paper json file>";

export type { PaperClaim };

// Words of a name, normalised
function nameWords(name: string): string[] {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.split(/[^\p{L}]+/u)
		.filter((word) => word !== "");
}

function surnameOf(name: string): string | undefined {
	return nameWords(name.split(",")[0] || "").at(-1);
}

type PageCheck = { problems: string[]; pdf: string | null };

// Failed checks, and its PDF
async function checkPage(claim: PaperClaim): Promise<PageCheck> {
	const answer = await request(claim.url);
	const refused = (why: string) => ({
		problems: [`page check: ${claim.url} ${why}`],
		pdf: null,
	});
	if ("problem" in answer) {
		return refused(answer.problem);
	}
	if (!answer.ok) {
		return refused(`answered HTTP ${answer.status}`);
	}
	const html = answer.text();
	const meta = pagePaper(html, claim.url);
	const problems: string[] = [];
	const title = ` ${normaliseTitle(claim.title)} `;
	const titles = [htmlToText(html), meta?.title ?? ""].map(
		(text) => ` ${normaliseTitle(text)} `,
	);
	if (!titles.some((text) => text.includes(title))) {
		problems.push(
			`title check: the page doesn't hold the title "${claim.title}"`,
		);
	}
	const surname = surnameOf(claim.authors[0] || "");
	const names = new Set(
		[htmlToText(html), ...(meta?.authors ?? [])].flatMap(nameWords),
	);
	if (surname === undefined || !names.has(surname)) {
		problems.push(
			`author check: the page doesn't hold the first author's surname "${surname ?? ""}"`,
		);
	}
	const pdf = citationPdf(metaTags(html), answer.finalUrl);
	return { problems: problems, pdf: pdf };
}

function crossrefProblems(
	claim: PaperClaim,
	doi: string,
	answer: CrossrefAnswer,
): string[] {
	if ("problem" in answer) {
		return [`Crossref check: Crossref ${answer.problem}`];
	}
	if ("missing" in answer) {
		return [`Crossref check: the record for ${doi} is ${answer.missing}`];
	}
	const problems: string[] = [];
	const recordTitle = String(answer.entry.title);
	// Title, optionally with subtitle
	const recordTitles = [recordTitle, `${recordTitle} ${answer.subtitle}`];
	if (
		!recordTitles.some(
			(title) => normaliseTitle(title) === normaliseTitle(claim.title),
		)
	) {
		let shown = recordTitle;
		if (answer.subtitle !== "") {
			shown = `${recordTitle}: ${answer.subtitle}`;
		}
		problems.push(
			`Crossref check: the record's title is "${shown}", the claim's is "${claim.title}"`,
		);
	}
	const recordAuthor = Array.isArray(answer.entry.authors)
		? String(answer.entry.authors[0])
		: "";
	if (surnameOf(recordAuthor) !== surnameOf(claim.authors[0] || "")) {
		problems.push(
			`Crossref check: the record's first author is "${recordAuthor}", the claim's is "${claim.authors[0]}"`,
		);
	}
	return problems;
}

// Crossref record or page
function evidenceOf(claim: PaperClaim): string {
	let evidence = `the page ${claim.url}`;
	if (claim.doi !== undefined) {
		evidence = `Crossref's record for doi:${claim.doi} (the page was not opened)`;
	}
	if (claim.published !== undefined) {
		evidence += `, and the published version's page ${claim.published.url}`;
	}
	return evidence;
}

// Null when fetchable
async function addressProblem(url: string): Promise<string | null> {
	const page = URL.parse(url);
	if (page === null || !/^https?:$/.test(page.protocol)) {
		return `address check: ${url} is not an https address`;
	}
	let standIn: boolean;
	try {
		standIn = (await publicAddress(url)) === null;
	} catch (error) {
		if (error instanceof FetchRefused) {
			return `address check: ${url} ${error.message}`;
		}
		throw error;
	}
	// http only for stand-ins
	if (page.protocol !== "https:" && !standIn) {
		return `address check: ${url} is not an https address`;
	}
	return null;
}

// Tests redirect via PUBLISHED_BASE
function readAddress(url: string): string {
	const base = process.env.PUBLISHED_BASE;
	if (!base) {
		return url;
	}
	const address = new URL(url);
	return new URL(address.pathname + address.search, base).href;
}

async function checkPublished(
	claim: PaperClaim,
	published: PublishedClaim,
): Promise<PageCheck> {
	const address = await addressProblem(published.url);
	const page =
		address === null
			? await checkPage({ ...claim, url: readAddress(published.url) })
			: { problems: [address], pdf: null };
	return {
		problems: page.problems.map((problem) => `published version ${problem}`),
		pdf: page.pdf,
	};
}

async function paperProblems(
	claim: PaperClaim,
): Promise<{ problems: string[]; crossref: CrossrefAnswer | null }> {
	const arxiv = arxivPaperOf(claim);
	if (arxiv !== null) {
		return {
			problems: [`the claim holds ${arxiv}: add the paper with arxiv.ts`],
			crossref: null,
		};
	}
	if (claim.doi !== undefined && !/^10\.\S+\/\S+$/.test(claim.doi)) {
		return {
			problems: [`DOI check: "${claim.doi}" is not a DOI`],
			crossref: null,
		};
	}
	const address = await addressProblem(claim.url);
	if (address !== null) {
		return { problems: [address], crossref: null };
	}
	if (claim.doi !== undefined) {
		// Crossref keeps DOIs lower-case
		const answer = await crossrefPaper(claim.doi.toLowerCase(), false);
		return {
			problems: crossrefProblems(claim, claim.doi, answer),
			crossref: answer,
		};
	}
	return { problems: (await checkPage(claim)).problems, crossref: null };
}

// Failed checks; [] when none
export async function claimProblems(claim: PaperClaim): Promise<string[]> {
	return (await claimEvidence(claim)).problems;
}

// Problems, Crossref's answer, published PDF
async function claimEvidence(claim: PaperClaim) {
	const [own, published] = await Promise.all([
		paperProblems(claim),
		claim.published === undefined
			? { problems: [], pdf: null }
			: checkPublished(claim, claim.published),
	]);
	return {
		problems: own.problems.concat(published.problems),
		crossref: own.crossref,
		publishedPdf: published.pdf,
	};
}

// The claim, or why not
function claimFrom(text: string): PaperClaim | string {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return "doesn't hold JSON";
	}
	const claim = paperClaimOf(value);
	if (Array.isArray(claim)) {
		return claim.join("; ");
	}
	return claim;
}

// Null when parseArgs refuses
function readOptions(args: string[]) {
	try {
		return parseArgs({
			args: args,
			options: {
				pick: { type: "string" },
				"pick-source": { type: "string" },
				"ad-hoc": { type: "boolean" },
			},
			allowPositionals: true,
			strict: true,
		});
	} catch {
		return null;
	}
}

async function main(args: string[]): Promise<void> {
	const parsed = takeDateOption(args);
	if (parsed === null || parsed.rest[0] !== "--append") {
		fail(USAGE);
	}
	const file = parsed.rest[1];
	const options = readOptions(parsed.rest.slice(2));
	const paperFile = options?.positionals[0];
	if (
		file === undefined ||
		options === null ||
		paperFile === undefined ||
		options.positionals.length !== 1
	) {
		fail(USAGE);
	}
	const pick = options.values.pick;
	const pickSource = options.values["pick-source"];
	if (pick !== undefined && pick !== "surprise") {
		fail('--pick accepts only "surprise"');
	}
	if (pickSource !== undefined && pick === undefined) {
		fail("--pick-source needs --pick surprise");
	}
	if (pickSource !== undefined && !/^https?:\/\/[^\s/]+/.test(pickSource)) {
		fail(`--pick-source must be an http or https URL, got "${pickSource}"`);
	}
	const today = jakartaToday();
	let day = today;
	if (parsed.date !== null) {
		const problem = runDateProblem(parsed.date, today);
		if (problem !== null) {
			fail(problem);
		}
		day = parsed.date;
	}

	let text: string;
	try {
		text = readFileSync(paperFile, "utf8");
	} catch (error) {
		fail(`can't read ${paperFile} (${errorCode(error)})`);
	}
	const claim = claimFrom(text);
	if (typeof claim === "string") {
		fail(`${paperFile} ${claim}`);
	}
	// DOIs are stored lower-case
	let id = `url:${claim.url}`;
	if (claim.doi !== undefined) {
		id = `doi:${claim.doi.toLowerCase()}`;
	}
	const existing = [...idsInText(readDigestsText(file)).other].map((known) =>
		known.toLowerCase(),
	);
	if (existing.includes(id.toLowerCase())) {
		fail(`already in ${file}, skipped: ${id}`);
	}

	const { problems, crossref, publishedPdf } = await claimEvidence(claim);
	if (problems.length > 0) {
		fail(`refused ${id}: ${problems.join("; ")}`);
	}
	// Link to Crossref's address
	let url = claim.url;
	if (claim.doi !== undefined) {
		url = `${CONSTANTS.doiBase}/${claim.doi.toLowerCase()}`;
	}
	// Abstract and venue from Crossref
	let abstract = claim.abstract ?? "";
	let venue = claim.venue;
	if (crossref !== null && "entry" in crossref) {
		abstract = String(crossref.entry.abstract ?? "");
		venue = String(crossref.entry.source ?? "");
	}
	const entry: Record<string, unknown> = proceedingsEntry({
		id: id,
		title: claim.title,
		authors: claim.authors,
		published: "",
		abstract: abstract,
		url: url,
		pdf: null,
		source: siteOf(claim.url) ?? "",
		note: venue,
		venueSource: claim.url,
	});
	if (crossref !== null && venue === "") {
		delete entry.venue;
		delete entry.venue_source;
	}
	if (claim.published !== undefined) {
		entry.camera_ready = {
			url: claim.published.url,
			venue: claim.published.venue,
			from: claim.published.url,
		};
		const { pdf } = claim.published;
		if (pdf !== undefined && URL.parse(pdf)?.href === publishedPdf) {
			entry.camera_ready_pdf = pdf;
		} else if (pdf !== undefined) {
			console.log(`left out ${pdf}: the published page doesn't name it`);
		}
	}
	if (pick !== undefined) {
		entry.pick = pick;
	}
	if (pickSource !== undefined) {
		entry.pick_source = pickSource;
	}
	if (options.values["ad-hoc"] === true) {
		entry.ad_hoc = true;
	}
	const entryIssues = entryProblems(entry, "check");
	if (entryIssues.length > 0) {
		fail(`refused ${id}: ${entryIssues.join("; ")}`);
	}
	try {
		appendDigestLine(file, day, [entry]);
	} catch (error) {
		fail(`can't append to ${file} (${errorCode(error)})`);
	}
	console.log(`appended ${id} ${claim.title}`);
	console.log(`checked against ${evidenceOf(claim)}`);
	console.log(`appended 1 paper to ${file}`);
}

// Only when run directly
if (import.meta.main) {
	await main(process.argv.slice(2));
}
