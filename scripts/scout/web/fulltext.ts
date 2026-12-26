// Full text of an item
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { type Fail, failer } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { failureReason } from "../../lib/fetch-problem.ts";
import {
	BodyTooLarge,
	type HttpFailure,
	MAX_REDIRECTS,
	request,
	TooManyRedirects,
} from "../../lib/http.ts";
import { FetchRefused } from "../../lib/public-address.ts";

const MAX_DOWNLOAD_MB = 100;
const MAX_TEXT_BYTES = 100 * 1024 * 1024;
const CHALLENGE_MAX_CHARACTERS = 3000;
const CHALLENGE_PHRASES = [
	"enable javascript and cookies",
	"just a moment...",
	"checking your browser",
	"attention required!",
	"please enable cookies",
	"verify you are human",
];
// New and old arXiv ids
const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z][a-z-]*(\.[A-Z]{2})?\/\d{7})(v\d+)?$/;
const ARXIV_URL = /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/(.+)$/;
const HTTP_URL = /^https?:\/\//;

const fail: Fail = failer("fulltext.ts");

function arxivIdOf(item: string): string | null {
	const path = ARXIV_URL.exec(item)?.[1];
	let id = item.replace(/^arxiv:/i, "");
	if (path !== undefined) {
		id = path.replace(/[?#].*$/s, "").replace(/\.pdf$/, "");
	}
	return ARXIV_ID.test(id) ? id : null;
}

function addressOf(item: string): { url: string; arxivId: string | null } {
	let url = item;
	const arxivId = arxivIdOf(item);
	if (item.startsWith("url:")) {
		url = item.slice("url:".length);
	} else if (item.startsWith("doi:")) {
		const base = process.env.DOI_BASE || CONSTANTS.doiBase;
		url = `${base}/${item.slice("doi:".length)}`;
	} else if (arxivId !== null) {
		url = `${process.env.ARXIV_PDF_BASE || CONSTANTS.arxivPdf}/${arxivId}`;
	}
	if (!HTTP_URL.test(url)) {
		fail(`"${item}" is not an arXiv id, URL, doi: or url:`);
	}
	return { url: url, arxivId: arxivId };
}

function realPathOf(folder: string): string {
	let existing = resolve(folder);
	const rest: string[] = [];
	while (!existsSync(existing)) {
		rest.unshift(basename(existing));
		existing = dirname(existing);
	}
	return join(realpathSync(existing), ...rest);
}

function temporaryFolder(folder: string): string {
	let systemTemp = "/tmp";
	const roots = [process.env.TMPDIR];
	if (process.platform === "darwin") {
		systemTemp = "/private/tmp";
		const userTemp = execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], {
			encoding: "utf8",
		});
		roots.push(userTemp.trim());
	}
	roots.push(systemTemp);
	const real = realPathOf(folder);
	for (const root of roots) {
		if (root && `${real}${sep}`.startsWith(join(realPathOf(root), sep))) {
			return real;
		}
	}
	const refusal = `"${folder}" is not inside TMPDIR or ${systemTemp}`;
	if (real === resolve(folder)) {
		fail(refusal);
	}
	fail(`${refusal}: it resolves to ${real}`);
}

function whyNotFetched({ url, finalUrl, problem, error }: HttpFailure): string {
	if (error instanceof BodyTooLarge) {
		return `larger than ${MAX_DOWNLOAD_MB} MB`;
	}
	if (error instanceof TooManyRedirects) {
		return `too many redirects (more than ${MAX_REDIRECTS})`;
	}
	if (error instanceof FetchRefused) {
		if (!HTTP_URL.test(finalUrl)) {
			return `redirect to ${finalUrl}, which is not an http or https address`;
		}
		if (finalUrl !== url) {
			return `redirect to ${finalUrl}: ${error.message}`;
		}
		return error.message;
	}
	if (error instanceof Error && error.name === "TimeoutError") {
		return problem;
	}
	return failureReason(error) ?? problem;
}

async function download(url: string) {
	const answer = await request(url, {
		headers: { "accept-encoding": "identity" },
		timeoutMs: CONSTANTS.curlTimeoutSeconds * 1000,
		maxBytes: MAX_DOWNLOAD_MB * 1024 * 1024,
	});
	if ("problem" in answer) {
		fail(`could not fetch ${url}: ${whyNotFetched(answer)}`);
	}
	if (answer.status >= 400) {
		fail(`could not fetch ${url}: HTTP ${answer.status}`);
	}
	const contentType = answer.headers.get("content-type") ?? "";
	return { bytes: answer.bytes, contentType: contentType };
}

function charsetOf(contentType: string, page: Buffer): string {
	const named =
		/charset="?([a-z0-9._:-]+)/i.exec(contentType) ??
		// latin1 keeps ASCII tags readable
		/<meta[^<>]*charset=["']?([a-z0-9._:-]+)/i.exec(page.toString("latin1"));
	return named?.[1]?.toLowerCase() ?? "UTF-8";
}

// Converters read stdin, not files
function convert(
	command: string,
	args: string[],
	input: Buffer,
	what: string,
	unread: string,
): Buffer {
	const seconds = Number(
		process.env.CONVERTER_TIMEOUT_SECONDS || CONSTANTS.converterTimeoutSeconds,
	);
	const ran = spawnSync(command, args, {
		input: input,
		stdio: ["pipe", "pipe", "inherit"],
		timeout: seconds * 1000,
		killSignal: "SIGKILL",
		maxBuffer: MAX_TEXT_BYTES,
	});
	if (ran.error && "code" in ran.error && ran.error.code === "ETIMEDOUT") {
		fail(`${command} ran more than ${seconds} seconds on ${what}`);
	}
	if (ran.status !== 0) {
		fail(unread);
	}
	return ran.stdout;
}

function pageText(page: Buffer, charset: string): Buffer {
	let command = "w3m";
	let args = `-dump -T text/html -I ${charset} -O UTF-8 -cols 1024`.split(" ");
	if (process.platform === "darwin") {
		command = "textutil";
		// -noload blocks page fetches
		args =
			`-noload -format html -inputencoding ${charset} -convert txt -stdin -stdout`.split(
				" ",
			);
	}
	return convert(
		command,
		args,
		page,
		"the page",
		`${command} could not read the page`,
	);
}

function isChallengePage(text: string): boolean {
	const lower = text.toLowerCase();
	return (
		text.length < CHALLENGE_MAX_CHARACTERS &&
		CHALLENGE_PHRASES.some((phrase) => lower.includes(phrase))
	);
}

async function main(item: string | undefined, folder: string) {
	if (item === undefined) {
		fail("usage: node scripts/scout/web/fulltext.ts <item> [output-dir]");
	}
	const { url, arxivId } = addressOf(item);
	const outDir = temporaryFolder(folder);
	const { bytes, contentType } = await download(url);

	const isPdf = bytes.subarray(0, 5).toString("latin1") === "%PDF-";
	if (arxivId !== null && !isPdf) {
		fail(`arXiv gave something that isn't a PDF for ${arxivId}: ${url}`);
	}
	// One _ per byte
	const name = Buffer.from(item)
		.toString("latin1")
		.replace(/[^A-Za-z0-9._-]/g, "_")
		.slice(0, 80);
	const txt = join(outDir, `${name}.txt`);
	let text: Buffer;
	if (isPdf || contentType.startsWith("application/pdf")) {
		// Plain mode keeps column order
		text = convert(
			"pdftotext",
			["-", "-"],
			bytes,
			`the PDF for ${item}`,
			`could not read the PDF for ${item}`,
		);
		mkdirSync(outDir, { recursive: true });
		writeFileSync(join(outDir, `${name}.pdf`), bytes);
	} else {
		text = pageText(bytes, charsetOf(contentType, bytes));
		if (isChallengePage(text.toString("utf8"))) {
			fail(
				`${url} answered with a page that asks for JavaScript or cookies, not the article`,
			);
		}
		mkdirSync(outDir, { recursive: true });
	}
	writeFileSync(txt, text);
	console.log(txt);
}

if (import.meta.main) {
	const temp = process.env.TMPDIR || "/tmp";
	await main(
		process.argv[2],
		process.argv[3] ||
			process.env.LIMINAL_TMP ||
			join(temp, "liminal-fulltext"),
	);
}
