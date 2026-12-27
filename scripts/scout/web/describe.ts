// Copy publishers' descriptions into entries
import { decodeHTMLAttribute } from "entities";
import { cleanText } from "../../../shared/clean-text.ts";
import type { JsonObject } from "../../../shared/narrow.ts";
import { cutAtWord } from "../../../shared/text.ts";
import { openDigests, type PlacedEntry } from "../../digests/digests-file.ts";
import { type Fail, failer } from "../../lib/cli.ts";
import { failureReason } from "../../lib/fetch-problem.ts";
import { attribute, type Tag, tagsNamed } from "../../lib/html.ts";
import { BodyTooLarge, type HttpFailure, request } from "../../lib/http.ts";
import { FetchRefused } from "../../lib/public-address.ts";
import { isUsableDescription } from "../usable-description.ts";

const fail: Fail = failer("describe.ts");

const USAGE = [
	"usage: node scripts/scout/web/describe.ts <digests file> <url> [<url> ...]",
	"   or: node scripts/scout/web/describe.ts <digests file> --summary <url> <summary>",
].join("\n");
// Papers carry arXiv's abstract instead
const DESCRIBED_TYPES: unknown[] = ["news", "article", "report"];
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const SUMMARY_LABEL = "[AI Summarized] ";
const BARE_LABEL = SUMMARY_LABEL.trim();

const DESCRIPTION_MAX = 500;

function headOf(html: string) {
	const end = html.search(/<\/head\b|<body\b/i);
	if (end === -1) {
		return html;
	}
	return html.slice(0, end);
}

function metaContent(metaTags: Tag[], key: string) {
	for (const tag of metaTags) {
		const tagKey =
			attribute(tag.text, "property") || attribute(tag.text, "name") || "";
		if (tagKey.toLowerCase() === key) {
			return attribute(tag.text, "content");
		}
	}
	return null;
}

function charsetIn(contentType: string) {
	const match = contentType.match(/charset\s*=\s*["']?([^"';\s]+)/i);
	if (match === null) {
		return null;
	}
	return match[1];
}

function metaCharset(bytes: Buffer) {
	// latin1 keeps ASCII tags readable
	const head = bytes.subarray(0, 4096).toString("latin1");
	for (const tag of tagsNamed(head, ["meta"])) {
		const charset = attribute(tag.text, "charset");
		if (charset !== null && charset.trim() !== "") {
			return charset.trim();
		}
		const httpEquiv = attribute(tag.text, "http-equiv") || "";
		if (httpEquiv.toLowerCase() === "content-type") {
			const declared = charsetIn(attribute(tag.text, "content") || "");
			if (declared !== null) {
				return declared;
			}
		}
	}
	return null;
}

function decodePage(bytes: Buffer, contentType: string) {
	const charset = charsetIn(contentType) || metaCharset(bytes) || "utf-8";
	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(charset);
	} catch {
		decoder = new TextDecoder("utf-8"); // unknown name throws RangeError
	}
	return decoder.decode(bytes);
}

function plainText(value: string) {
	return cleanText(decodeHTMLAttribute(value), "markup");
}

export function pageDescriptions(html: string): string[] {
	const metaTags = tagsNamed(headOf(html), ["meta"]);
	const descriptions: string[] = [];
	for (const key of ["og:description", "description"]) {
		const content = metaContent(metaTags, key);
		if (content !== null && plainText(content) !== "") {
			descriptions.push(plainText(content));
		}
	}
	return descriptions;
}

export function pageDescription(html: string): string | null {
	const usable = pageDescriptions(html).find(isUsableDescription);
	if (usable === undefined) {
		return null;
	}
	return cutAtWord(usable, DESCRIPTION_MAX);
}

export function summaryText(text: string): string | null {
	let words = text.replace(/\s+/g, " ").trim();
	// Never write the label twice
	if (words.startsWith(BARE_LABEL)) {
		words = words.slice(BARE_LABEL.length).trim();
	}
	if (words === "") {
		return null;
	}
	return SUMMARY_LABEL + words;
}

function hasDescription(entry: JsonObject) {
	return (
		typeof entry.description === "string" && entry.description.trim() !== ""
	);
}

function openForDescribing(file: string) {
	return openDigests(file, fail, {
		notWritten: (_path, code) => `couldn't write ${file}: ${code}`,
	});
}

function entriesWithUrl(
	entries: PlacedEntry[],
	url: string,
	described: boolean,
) {
	return entries.filter(
		({ entry }) =>
			DESCRIBED_TYPES.includes(entry.type) === described && entry.url === url,
	);
}

function idOf(entry: JsonObject) {
	return entry.id || `url:${entry.url}`;
}

function addSummary(args: string[]) {
	const file = args[0];
	const url = args[2];
	const summary = args[3];
	if (
		args.length !== 4 ||
		args[1] !== "--summary" ||
		file === undefined ||
		url === undefined ||
		summary === undefined
	) {
		console.error("describe.ts: --summary needs a URL and a summary");
		console.error(USAGE);
		process.exit(1);
	}
	const description = summaryText(summary);
	if (description === null) {
		fail("the summary is empty");
	}
	const digests = openForDescribing(file);
	const matches = entriesWithUrl(digests.entries, url, true);
	const firstMatch = matches[0];
	if (firstMatch === undefined) {
		const other = entriesWithUrl(digests.entries, url, false)[0];
		if (other !== undefined) {
			fail(
				`only news, articles and reports take a summary (${idOf(other.entry)})`,
			);
		}
		fail(`no news, article or report has the URL ${url}`);
	}

	const changedLines = new Set<number>();
	const summarized: unknown[] = [];
	for (const match of matches) {
		if (!hasDescription(match.entry)) {
			match.entry.description = description;
			changedLines.add(match.index);
			summarized.push(idOf(match.entry));
		}
	}
	if (summarized.length === 0) {
		fail(
			`${idOf(firstMatch.entry)} already has a description; a summary never replaces it`,
		);
	}

	digests.save(changedLines);
	for (const id of summarized) {
		console.log(`summarized ${id}`);
	}
}

function whyNotRead({ url, finalUrl, error }: HttpFailure) {
	if (error instanceof BodyTooLarge) {
		return "larger than 2 MB";
	}
	const protocol = URL.parse(finalUrl)?.protocol ?? "";
	if (!["http:", "https:", ""].includes(protocol)) {
		return `redirect to ${finalUrl}: not http or https`;
	}
	if (error instanceof FetchRefused && finalUrl !== url) {
		return `redirect to ${finalUrl}: ${error.message}`;
	}
	// The cause says what broke
	if (error instanceof Error && error.cause instanceof Error) {
		return error.cause.message;
	}
	return failureReason(error);
}

async function describePage(
	url: string,
): Promise<{ problem: string } | { description: string }> {
	const answer = await request(url, {
		headers: { "accept-encoding": "identity" },
		maxBytes: MAX_PAGE_BYTES,
	});
	const { status } = answer;
	if (status !== undefined && (status < 200 || status >= 300)) {
		return { problem: `could not fetch ${url}: HTTP ${status}` };
	}
	if ("problem" in answer) {
		return { problem: `could not fetch ${url}: ${whyNotRead(answer)}` };
	}
	const html = decodePage(
		answer.bytes,
		answer.headers.get("content-type") ?? "",
	);
	if (pageDescriptions(html).length === 0) {
		return { problem: `no description on the page: ${url}` };
	}
	const description = pageDescription(html);
	if (description === null) {
		return { problem: `no usable description on the page: ${url}` };
	}
	return { description: description };
}

async function main(args: string[]) {
	// --summary anywhere means summary form
	if (args.includes("--summary")) {
		addSummary(args);
		return;
	}
	const file = args[0];
	const urls = [...new Set(args.slice(1))];
	if (!file || urls.length === 0) {
		console.error(USAGE);
		process.exit(1);
	}
	const decided = urlsToFetch(file, urls);

	const answers = await Promise.all(
		decided.toFetch.map((url) => describePage(url)),
	);
	const written = addDescriptions(file, decided.toFetch, answers);
	let noun = "descriptions";
	if (written.added === 1) {
		noun = "description";
	}
	console.log(`added ${written.added} ${noun} to ${file}`);

	// exit() could cut off output
	if (decided.failed || written.failed) {
		process.exitCode = 1;
	}
}

function urlsToFetch(file: string, urls: string[]) {
	let failed = false;
	const toFetch: string[] = [];
	const before = openForDescribing(file);
	for (const url of urls) {
		const matches = entriesWithUrl(before.entries, url, true);
		if (matches.length === 0) {
			console.error(`describe.ts: no news, article or report entry: ${url}`);
			failed = true;
		} else if (matches.every((match) => hasDescription(match.entry))) {
			console.error(`describe.ts: already described, skipped: ${url}`);
		} else {
			toFetch.push(url);
		}
	}
	return { toFetch: toFetch, failed: failed };
}

function addDescriptions(
	file: string,
	toFetch: string[],
	answers: Awaited<ReturnType<typeof describePage>>[],
) {
	let failed = false;
	// Reread: others may have appended
	const current = openForDescribing(file);
	const changedLines = new Set<number>();
	let added = 0;
	for (let i = 0; i < toFetch.length; i++) {
		const answer = answers[i];
		const url = toFetch[i];
		if (answer === undefined || url === undefined) {
			continue;
		}
		if ("problem" in answer) {
			console.error(`describe.ts: ${answer.problem}`);
			failed = true;
			continue;
		}
		for (const match of entriesWithUrl(current.entries, url, true)) {
			if (!hasDescription(match.entry)) {
				match.entry.description = answer.description;
				changedLines.add(match.index);
				added += 1;
			}
		}
	}

	current.save(changedLines);
	return { added: added, failed: failed };
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
