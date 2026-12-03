// Append a paper that has no arXiv id from its own metadata, once Crossref's record (with a DOI) or its page (without)
// agrees with it.
// Usage: node scripts/scout/web/paper.ts --append <digests file> [--date YYYY-MM-DD]
//        [--pick surprise --pick-source <url>] <paper json file>
// --ad-hoc (add.yml) marks the paper "ad_hoc": true, after its other fields; status leaves such papers out of "papers
// today". The usage line leaves it out, as add.yml's own option.
// The file holds one PaperClaim as JSON. A claim with a DOI is checked against Crossref's record for the DOI (the same
// title and first author's surname), and its page is not opened; a claim without one is checked against its page,
// which must load and hold the title and the first author's surname. The address must be https and public either way,
// and the run prints which evidence it used. A claim's published version (url, venue, and the PDF's address) is checked
// against its own page the same way, and fills the entry's camera_ready and camera_ready_pdf; the PDF is not opened.
// Environment: CROSSREF_API (stand-in for Crossref, tests only); PUBLISHED_BASE (where the published version's page is
// read from, tests only); LIMINAL_TODAY (YYYY-MM-DD) is taken as today in Asia/Jakarta,
// tests only.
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
	crossrefPaper,
	pagePaper,
	proceedingsEntry,
	siteOf,
} from "../proceedings/sites.ts";

const fail: Fail = failer("paper.ts");

const USAGE =
	"usage: node scripts/scout/web/paper.ts --append <digests file> [--date YYYY-MM-DD] " +
	"[--pick surprise --pick-source <url>] <paper json file>";

export type { PaperClaim };

// A name's words as the surname check compares them: accents and case dropped, split at anything but a letter.
function nameWords(name: string): string[] {
	return name
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.split(/[^\p{L}]+/u)
		.filter((word) => word !== "");
}

// The surname of "Given Family" or "Family, Given": its last word, or the one before the comma.
function surnameOf(name: string): string | undefined {
	return nameWords(name.split(",")[0] || "").at(-1);
}

// What is wrong with the page: it answered an error status, or it lacks the title or the first author's surname,
// in its text or in its citation_title and citation_author tags.
async function pageProblems(claim: PaperClaim): Promise<string[]> {
	const answer = await request(claim.url);
	if ("problem" in answer) {
		return [`page check: ${claim.url} ${answer.problem}`];
	}
	if (!answer.ok) {
		return [`page check: ${claim.url} answered HTTP ${answer.status}`];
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
	return problems;
}

// What is wrong with the claim against Crossref's record for its DOI: the record is missing, or its title or first
// author is another. The paper's page is not opened.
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
	// The title alone, or followed by the subtitle Crossref keeps in a field of its own.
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

// The evidence claimProblems checks a claim against: Crossref's record for its DOI, else its page.
export function evidenceOf(claim: PaperClaim): string {
	let evidence = `the page ${claim.url}`;
	if (claim.doi !== undefined) {
		evidence = `Crossref's record for doi:${claim.doi} (the page was not opened)`;
	}
	if (claim.published !== undefined) {
		evidence += `, and the published version's page ${claim.published.url}`;
	}
	return evidence;
}

// Why an address can't be fetched: it isn't https, or it names this machine or a private network; null when it can.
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
	// A plain http address is allowed only for a stand-in LIMINAL_ALLOW_LOCAL names.
	if (page.protocol !== "https:" && !standIn) {
		return `address check: ${url} is not an https address`;
	}
	return null;
}

// The published page's address as read: under PUBLISHED_BASE when a test sets it.
function readAddress(url: string): string {
	const base = process.env.PUBLISHED_BASE;
	if (!base) {
		return url;
	}
	const address = new URL(url);
	return new URL(address.pathname + address.search, base).href;
}

// What is wrong with the published version: its address, or its page lacking the paper's title or first author.
async function publishedProblems(
	claim: PaperClaim,
	published: PublishedClaim,
): Promise<string[]> {
	const address = await addressProblem(published.url);
	const problems =
		address === null
			? await pageProblems({ ...claim, url: readAddress(published.url) })
			: [address];
	return problems.map((problem) => `published version ${problem}`);
}

// What is wrong with the claim itself: Crossref's record (with a DOI) or its page (without) disagrees with it. With a
// DOI whose record was read, the record's answer comes with the problems.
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
		// A DOI is the same in any case; Crossref keeps it in lower case.
		const answer = await crossrefPaper(claim.doi.toLowerCase(), false);
		return {
			problems: crossrefProblems(claim, claim.doi, answer),
			crossref: answer,
		};
	}
	return { problems: await pageProblems(claim), crossref: null };
}

// Each check the claim failed, as a phrase; [] when Crossref's record (with a DOI) or its page (without) agrees with it,
// and the published version's page, when the claim has one, holds the title and the first author's surname.
export async function claimProblems(claim: PaperClaim): Promise<string[]> {
	return (await claimEvidence(claim)).problems;
}

// claimProblems, with the Crossref answer the claim's DOI got (null without a DOI, or when the DOI was not asked).
async function claimEvidence(
	claim: PaperClaim,
): Promise<{ problems: string[]; crossref: CrossrefAnswer | null }> {
	const [own, published] = await Promise.all([
		paperProblems(claim),
		claim.published === undefined
			? []
			: publishedProblems(claim, claim.published),
	]);
	return {
		problems: own.problems.concat(published),
		crossref: own.crossref,
	};
}

// The paper file as a claim, or why it isn't one.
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

// The command line after "--append <file>": --pick and --pick-source, and the paper file; null when parseArgs
// refuses it.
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
	// A DOI is the same in any case; Crossref writes it, and the digests file keeps it, in lower case.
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

	const { problems, crossref } = await claimEvidence(claim);
	if (problems.length > 0) {
		fail(`refused ${id}: ${problems.join("; ")}`);
	}
	// A paper with a DOI links to the address Crossref vouched for, not to the claim's.
	let url = claim.url;
	if (claim.doi !== undefined) {
		url = `${CONSTANTS.doiBase}/${claim.doi.toLowerCase()}`;
	}
	// With a DOI the abstract and the venue are Crossref's, not the claim's.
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
		if (claim.published.pdf !== undefined) {
			entry.camera_ready_pdf = claim.published.pdf;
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

// Run only when called as a script, not when imported.
if (import.meta.main) {
	await main(process.argv.slice(2));
}
