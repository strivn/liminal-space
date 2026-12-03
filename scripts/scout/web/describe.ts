// Copy publishers' descriptions into entries
import { existsSync } from "node:fs";
import {
	request as httpRequest,
	type IncomingHttpHeaders,
	type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { Readable } from "node:stream";
import { decodeHTML, decodeHTMLAttribute } from "entities";
import {
	cutAtWord,
	isUsableDescription,
	withoutControlCharacters,
} from "../../../shared/entry-checks.ts";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import {
	type ParsedLine,
	readDigests,
	writeChangedLines,
} from "../../digests/digests-file.ts";
import { type Fail, failer } from "../../lib/cli.ts";
import CONSTANTS from "../../lib/constants.json" with { type: "json" };
import { failureReason } from "../../lib/fetch-problem.ts";
import { attribute, type Tag, tagsNamed } from "../../lib/html.ts";
import { FetchRefused, publicAddress } from "../../lib/public-address.ts";

const fail: Fail = failer("describe.ts");

const USAGE = [
	"usage: node scripts/scout/web/describe.ts <digests file> <url> [<url> ...]",
	"   or: node scripts/scout/web/describe.ts <digests file> --summary <url> <summary>",
].join("\n");
// Papers carry arXiv's abstract instead
const DESCRIBED_TYPES: unknown[] = ["news", "article", "report"];
const FETCH_TIMEOUT_MS = CONSTANTS.requestTimeoutMs;
const MAX_REDIRECTS = 5;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const SUMMARY_LABEL = "[AI Summarized] ";
const BARE_LABEL = SUMMARY_LABEL.trim();

const DESCRIPTION_MAX = 500;

type EntryMatch = { index: number; entry: JsonObject };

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

const REFERENCE = /&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi;

const MARKUP_CHARACTERS = ["<", ">", "&"];

// Some publishers escape twice
function decodeTwiceEscaped(reference: string) {
	const character = decodeHTML(reference);
	if (MARKUP_CHARACTERS.includes(character)) {
		return reference;
	}
	return character;
}

function plainText(value: string) {
	const decoded = decodeHTMLAttribute(value)
		.replace(REFERENCE, decodeTwiceEscaped)
		.replace(/\s+/g, " ");
	return withoutControlCharacters(decoded).replace(/\s+/g, " ").trim();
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

function entriesWithUrl(
	digests: ParsedLine[],
	url: string,
	described: boolean,
) {
	const matches: EntryMatch[] = [];
	for (const { index, digest } of digests) {
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) {
			continue;
		}
		const entries: unknown[] = digest.entries;
		for (const entry of entries) {
			if (!isJsonObject(entry)) {
				continue;
			}
			if (
				DESCRIBED_TYPES.includes(entry.type) === described &&
				entry.url === url
			) {
				matches.push({ index: index, entry: entry });
			}
		}
	}
	return matches;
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
	if (!existsSync(file)) {
		fail(`${file} doesn't exist`);
	}

	const current = readDigests(file, (line, problem) =>
		fail(`line ${line} of ${file} ${problem}`),
	);
	const matches = entriesWithUrl(current.digests, url, true);
	const firstMatch = matches[0];
	if (firstMatch === undefined) {
		const other = entriesWithUrl(current.digests, url, false)[0];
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

	writeChangedLines(file, current, changedLines, (_real, code) =>
		fail(`couldn't write ${file}: ${code}`),
	);
	for (const id of summarized) {
		console.log(`summarized ${id}`);
	}
}

export type PageAnswer = {
	status: number;
	headers: IncomingHttpHeaders;
	body: Readable;
	close: () => void;
};
export function fetchPage(
	address: string,
	checked: { address: string; port: string } | null,
	signal: AbortSignal,
): Promise<PageAnswer> {
	const url = new URL(address);
	// No connection reuse across hops
	const options: RequestOptions = {
		headers: { "user-agent": CONSTANTS.userAgent },
		signal: signal,
		agent: false,
	};
	if (checked !== null) {
		// Connect to the checked address
		const family = isIP(checked.address);
		options.lookup = ((
			_host: string,
			lookupOptions: { all?: boolean },
			callback: (...answer: unknown[]) => void,
		) => {
			if (lookupOptions.all) {
				callback(null, [{ address: checked.address, family: family }]);
			} else {
				callback(null, checked.address, family);
			}
		}) as RequestOptions["lookup"];
	}
	let request = httpRequest;
	if (url.protocol === "https:") {
		request = httpsRequest;
	}
	return new Promise((resolve, reject) => {
		const req = request(url, options, (res) => {
			resolve({
				status: res.statusCode || 0,
				headers: res.headers,
				body: res,
				close: () => req.destroy(),
			});
		});
		req.on("error", reject);
		req.end();
	});
}

export async function readPageBody(
	response: PageAnswer,
): Promise<Buffer | null> {
	// Declared length past the limit
	if (Number(response.headers["content-length"]) > MAX_PAGE_BYTES) {
		response.close();
		return null;
	}
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of response.body) {
		const bytes = Buffer.from(chunk);
		total += bytes.length;
		if (total > MAX_PAGE_BYTES) {
			response.close();
			return null;
		}
		chunks.push(bytes);
	}
	return Buffer.concat(chunks);
}

async function describePage(
	url: string,
): Promise<{ problem: string } | { description: string }> {
	let html: string;
	let address = url;
	try {
		const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
		let response: PageAnswer | null = null;
		for (let hop = 0; hop <= MAX_REDIRECTS && response === null; hop++) {
			// Refuse non-web redirect targets
			const protocol = new URL(address).protocol;
			if (protocol !== "http:" && protocol !== "https:") {
				return {
					problem: `could not fetch ${url}: redirect to ${address}: not http or https`,
				};
			}
			// biome-ignore lint/performance/noAwaitInLoops: each hop's address comes from the answer to the one before
			const checked = await publicAddress(address);
			const answer = await fetchPage(address, checked, signal);
			const location = answer.headers.location;
			if (
				answer.status >= 300 &&
				answer.status < 400 &&
				location !== undefined
			) {
				answer.close();
				address = new URL(location, address).href;
			} else {
				response = answer;
			}
		}
		if (response === null) {
			return {
				problem: `could not fetch ${url}: more than ${MAX_REDIRECTS} redirects`,
			};
		}
		if (response.status < 200 || response.status >= 300) {
			response.close();
			return { problem: `could not fetch ${url}: HTTP ${response.status}` };
		}
		const bytes = await readPageBody(response);
		if (bytes === null) {
			return { problem: `could not fetch ${url}: larger than 2 MB` };
		}
		html = decodePage(bytes, response.headers["content-type"] || "");
	} catch (error) {
		if (error instanceof FetchRefused) {
			let hop = "";
			if (address !== url) {
				hop = `redirect to ${address}: `;
			}
			return { problem: `could not fetch ${url}: ${hop}${error.message}` };
		}
		return { problem: `could not fetch ${url}: ${failureReason(error)}` };
	}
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
	if (!existsSync(file)) {
		fail(`${file} doesn't exist`);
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
	const before = readDigests(file, (line, problem) =>
		fail(`line ${line} of ${file} ${problem}`),
	);
	for (const url of urls) {
		const matches = entriesWithUrl(before.digests, url, true);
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
	const current = readDigests(file, (line, problem) =>
		fail(`line ${line} of ${file} ${problem}`),
	);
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
		for (const match of entriesWithUrl(current.digests, url, true)) {
			if (!hasDescription(match.entry)) {
				match.entry.description = answer.description;
				changedLines.add(match.index);
				added += 1;
			}
		}
	}

	if (changedLines.size > 0) {
		writeChangedLines(file, current, changedLines, (_real, code) =>
			fail(`couldn't write ${file}: ${code}`),
		);
	}
	return { added: added, failed: failed };
}

if (import.meta.main) {
	await main(process.argv.slice(2));
}
