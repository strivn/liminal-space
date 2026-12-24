// Build the folder Cloudflare serves
import { createHash, randomBytes } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readLines, UnloadedLine } from "../../shared/digest-lines.ts";
import { FIELD_CAPS } from "../../shared/entry-checks.ts";
import { digestMarkdown } from "../../shared/entry-markdown.ts";
import { LAB_FIGURE_ADDRESSES } from "../../shared/lab-figures.ts";
import {
	errorCode,
	isJsonObject,
	type JsonObject,
} from "../../shared/narrow.ts";
import { SERVICE_WORKER_POLICY } from "../../shared/notify-protocol.ts";
import {
	type CharDictionaryRow,
	type CharDrawing,
	type CharFile,
	type CharPart,
	charFilePath,
	FIRST_DAYS,
	INDEX_PATH,
	type IndexDay,
	type IndexEntry,
	MONTHS_FOLDER,
	type MonthLine,
	NEWEST_PATH,
	type NewestFile,
	SEARCH_PATH,
	SELECTED_PATH,
	type SearchEntry,
	type SearchFile,
	type SelectedFile,
	type SelectedPaper,
	type SiteIndex,
	STUDY_CHARS_FOLDER,
	STUDY_FOLDER,
} from "../../shared/site-data-shape.ts";
import { hasText, isDay } from "../../shared/text.ts";
import { standoutsPath } from "../lib/standouts.ts";

const SITE_FOLDER =
	process.env.LIMINAL_SITE ||
	fileURLToPath(new URL("../../site/", import.meta.url));
const PAGE_FILES = [
	"index.html",
	"404.html",
	"app.js",
	"claude-markdown.js",
	"study-strokes.js",
	"style.css",
	"arxiv-logomark-small.svg",
	"claude-sonnet.svg",
	"manifest.webmanifest",
];
const PAGE_FOLDERS = ["katex", "fonts", "icons", "app-icon"];
const PAGE_PATH = "liminal-space";
const OWNER_FOLDER = "owner";
const DIGESTS_FOLDER = "digests";
// Relative href and src addresses
const RELATIVE_ADDRESS = /\b(href|src)="(?![a-zA-Z][a-zA-Z0-9+.-]*:|\/|#)/g;
// Owner's copy only links manifest
const OWNER_MANIFEST_LINK =
	'  <link rel="manifest" href="../manifest.webmanifest">\n</head>';
const SELECTED_PRELOAD =
	'  <link rel="preload" href="data/selected.json" as="fetch" crossorigin>\n';
const OWNER_PAGE_CLASS = {
	from: 'class="page page--with-contents"',
	to: 'class="page page--with-contents page--owner"',
};
const PAGE_URL = `https://ivan.wiryadi.com/${PAGE_PATH}/`;
const LAB_IMAGES = [...new Set(Object.values(LAB_FIGURE_ADDRESSES).flat())];
const CONTENT_SECURITY_POLICY =
	`default-src 'none'; script-src ${PAGE_URL} https://static.cloudflareinsights.com; style-src 'self'; style-src-attr 'unsafe-inline'; ` +
	`img-src 'self' data: https://arxiv.org ${LAB_IMAGES.join(" ")}; ` +
	"font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
	// Only DOMPurify may write HTML
	`require-trusted-types-for 'script'; trusted-types dompurify ${SERVICE_WORKER_POLICY}`;
const KEEP_A_YEAR = "  Cache-Control: public, max-age=31536000, immutable";
const KEPT_FILES = [
	"app.js",
	"claude-markdown.js",
	"study-strokes.js",
	"style.css",
	"katex/",
	"fonts/",
];
const KEEP_A_DAY = "  Cache-Control: public, max-age=86400";
// Address is the second group
const HTML_REFERENCE = /\b(href|src)="([^"?#]+)"/g;
const CSS_REFERENCE = /url\((["']?)([^"'?#)]+)\1\)/g;
const SCRIPT_REFERENCE = /\b(import)\("([^"?#]+)"\)/g;
const HEADERS = [
	`/${PAGE_PATH}/${MONTHS_FOLDER}/*`,
	KEEP_A_YEAR,
	`/${PAGE_PATH}/${INDEX_PATH}`,
	"  Cache-Control: no-cache",
	`/${PAGE_PATH}/${STUDY_FOLDER}/words/*`,
	"  Cache-Control: no-cache",
	`/${PAGE_PATH}/${STUDY_CHARS_FOLDER}/*`,
	KEEP_A_YEAR,
	`/${PAGE_PATH}/${SELECTED_PATH}`,
	"  Cache-Control: no-cache",
	`/${PAGE_PATH}/${SEARCH_PATH}`,
	"  Cache-Control: no-cache",
	`/${PAGE_PATH}/${NEWEST_PATH}`,
	"  Cache-Control: no-cache",
	...KEPT_FILES.flatMap((kept) => [
		`/${PAGE_PATH}/${kept.replace(/\/$/, "/*")}`,
		KEEP_A_YEAR,
	]),
	`/${PAGE_PATH}/icons/*`,
	KEEP_A_DAY,
	`/${PAGE_PATH}/app-icon/*`,
	KEEP_A_DAY,
	`/${PAGE_PATH}/*`,
	`  Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`,
	"/*",
	"  Strict-Transport-Security: max-age=31536000",
	"  Cross-Origin-Opener-Policy: same-origin",
	"  X-Content-Type-Options: nosniff",
	"  Referrer-Policy: strict-origin-when-cross-origin",
	"  Permissions-Policy: camera=(), microphone=(), geolocation=()",
	"",
].join("\n");
const SITEMAP_FILE = "sitemap.xml";
const SITEMAP = [
	'<?xml version="1.0" encoding="UTF-8"?>',
	'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
	`  <url><loc>${PAGE_URL}</loc></url>`,
	"</urlset>",
	"",
].join("\n");
const REDIRECTS = `/${PAGE_PATH} /${PAGE_PATH}/ 308\n`;
const PRIVATE_PATHS = [
	`Disallow: /${PAGE_PATH}/data/`,
	`Disallow: /${PAGE_PATH}/owner/`,
	`Disallow: /${PAGE_PATH}/api/`,
	`Disallow: /${PAGE_PATH}/mcp`,
];
const ROBOTS = [
	"User-agent: Claude-User",
	"User-agent: ChatGPT-User",
	"User-agent: Perplexity-User",
	`Allow: /${PAGE_PATH}/${DIGESTS_FOLDER}/`,
	...PRIVATE_PATHS,
	"",
	"User-agent: *",
	`Disallow: /${PAGE_PATH}/${DIGESTS_FOLDER}/`,
	...PRIVATE_PATHS,
	"",
	`Sitemap: ${PAGE_URL}${SITEMAP_FILE}`,
	"",
].join("\n");

const STAGING_ROBOTS = "User-agent: *\nDisallow: /\n";
const SELF_SCRIPTS = (headers: string) =>
	headers.replace(`script-src ${PAGE_URL}`, "script-src 'self'");
const STAGING_HEADERS = SELF_SCRIPTS(
	HEADERS.replace("\n/*\n", "\n/*\n  X-Robots-Tag: noindex\n"),
);
const LOCAL_HEADERS = SELF_SCRIPTS(HEADERS);
const COMMIT_ID = /^[0-9a-f]{7,40}$/;

type StagingBuild = { commit: string };

class BuildFailure extends Error {}

function contentHash(text: string) {
	return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

function isKept(relative: string) {
	return KEPT_FILES.some(
		(kept) =>
			relative === kept || (kept.endsWith("/") && relative.startsWith(kept)),
	);
}

// Rewrite referenced files first
function versionReferences(page: string, relative: string, pattern: RegExp) {
	const file = join(page, relative);
	const from = posix.dirname(relative);
	const text = readFileSync(file, "utf8").replace(
		pattern,
		(reference: string, _before: string, address: string) => {
			const target = posix.normalize(posix.join(from, address));
			if (!isKept(target) || !existsSync(join(page, target))) {
				return reference;
			}
			const hash = createHash("sha256")
				.update(readFileSync(join(page, target)))
				.digest("hex")
				.slice(0, 12);
			return reference.replace(address, `${address}?v=${hash}`);
		},
	);
	writeFileSync(file, text);
}

function indexEntries(entries: unknown[]): IndexEntry[] {
	const listed: IndexEntry[] = [];
	for (const entry of entries) {
		if (!isJsonObject(entry) || typeof entry.id !== "string") {
			continue;
		}
		let type = "";
		if (typeof entry.type === "string") {
			type = entry.type;
		}
		listed.push({ id: entry.id, type: type });
	}
	return listed;
}

function newestFirst(a: IndexDay, b: IndexDay) {
	if (a.date > b.date) {
		return -1;
	}
	if (a.date < b.date) {
		return 1;
	}
	return 0;
}

export function siteData(text: string): {
	index: SiteIndex;
	months: Map<string, string>;
} {
	const monthLines = new Map<string, MonthLine[]>();
	const days = new Map<string, IndexDay>();
	for (const line of readLines(text)) {
		if (line.problem !== undefined) {
			throw new UnloadedLine(line.number, line.problem);
		}
		const digest = line.digest;
		if (!isJsonObject(digest) || !Array.isArray(digest.entries)) {
			throw new UnloadedLine(
				line.number,
				"doesn't load (entries must be a list)",
			);
		}
		if (!isDay(digest.date)) {
			throw new UnloadedLine(
				line.number,
				"doesn't load (date must be YYYY-MM-DD)",
			);
		}
		const date = digest.date;
		const entries: unknown[] = digest.entries;
		const month = date.slice(0, 7);
		let lines = monthLines.get(month);
		if (lines === undefined) {
			lines = [];
			monthLines.set(month, lines);
		}
		lines.push({ date: date, entries: entries });
		let day = days.get(date);
		if (day === undefined) {
			day = { date: date, month: month, entries: [] };
			days.set(date, day);
		}
		for (const listed of indexEntries(entries)) {
			day.entries.push(listed);
		}
	}

	const months = new Map<string, string>();
	const monthNames: Record<string, string> = {};
	monthLines.forEach((lines, month) => {
		const json = JSON.stringify({ lines: lines });
		const name = `months/${month}.${contentHash(json)}.json`;
		months.set(name, json);
		monthNames[month] = name;
	});
	const sortedDays = Array.from(days.values()).sort(newestFirst);
	return { index: { days: sortedDays, months: monthNames }, months: months };
}

export function digestFiles(
	data: ReturnType<typeof siteData>,
): Map<string, string> {
	const entriesByDay = new Map<string, JsonObject[]>();
	data.months.forEach((json) => {
		const month: { lines: MonthLine[] } = JSON.parse(json);
		for (const line of month.lines) {
			let entries = entriesByDay.get(line.date);
			if (entries === undefined) {
				entries = [];
				entriesByDay.set(line.date, entries);
			}
			for (const entry of line.entries) {
				if (isJsonObject(entry) && typeof entry.id === "string") {
					entries.push(entry);
				}
			}
		}
	});

	const files = new Map<string, string>();
	const listed: string[] = [];
	for (const day of data.index.days) {
		const entries = entriesByDay.get(day.date) || [];
		files.set(`${day.date}.md`, digestMarkdown(day.date, entries));
		let count = `${entries.length} entries`;
		if (entries.length === 1) {
			count = "1 entry";
		}
		listed.push(`- [${day.date}](${day.date}.md): ${count}`);
	}
	let list = "No digests yet.";
	if (listed.length > 0) {
		list = listed.join("\n");
	}
	files.set(
		"index.md",
		"# Liminal space digests\n\n" +
			"A daily reading list: papers, news, articles and reports. One Markdown file a day, newest first; " +
			"each lists its entries under Papers, From the labs, LessWrong and News, in that order.\n\n" +
			`${list}\n`,
	);
	return files;
}

function selectedFile(rows: unknown): SelectedFile {
	const unreadable = new BuildFailure(
		"the marked papers must be a list of {entry, date, note}",
	);
	if (!Array.isArray(rows)) {
		throw unreadable;
	}
	const papers: SelectedPaper[] = [];
	for (const row of rows) {
		if (
			!isJsonObject(row) ||
			!isJsonObject(row.entry) ||
			typeof row.entry.id !== "string" ||
			!isDay(row.date) ||
			typeof row.note !== "string"
		) {
			throw unreadable;
		}
		papers.push({ entry: row.entry, date: row.date, note: row.note });
	}
	papers.sort(
		(a, b) =>
			b.date.localeCompare(a.date) ||
			entryId(a.entry).localeCompare(entryId(b.entry)),
	);
	return { papers: papers };
}

function entryId(entry: unknown): string {
	if (isJsonObject(entry) && typeof entry.id === "string") {
		return entry.id;
	}
	return "";
}

function readSelected(digestsFile: string): SelectedFile {
	const file = standoutsPath(digestsFile);
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			return { papers: [] };
		}
		throw new BuildFailure(`can't read ${file} (${errorCode(error)})`);
	}
	let rows: unknown;
	try {
		rows = JSON.parse(text);
	} catch {
		throw new BuildFailure(`${file} is not JSON`);
	}
	return selectedFile(rows);
}

export function searchFile(lines: unknown[]): SearchFile {
	const entries: SearchEntry[] = [];
	for (const line of lines) {
		if (
			!isJsonObject(line) ||
			!isDay(line.date) ||
			!Array.isArray(line.entries)
		) {
			continue;
		}
		for (const entry of line.entries) {
			if (!isJsonObject(entry) || typeof entry.id !== "string") {
				continue;
			}
			entries.push({
				id: entry.id,
				date: line.date,
				type: typeof entry.type === "string" ? entry.type : "",
				topic: mainTopic(entry.openalex),
				keywords: keywordsOf(entry.openalex),
				venue:
					hasText(entry.venue) && entry.venue.length <= FIELD_CAPS.source
						? entry.venue
						: null,
			});
		}
	}
	return { entries: entries };
}

function mainTopic(openalex: unknown): SearchEntry["topic"] {
	if (!isJsonObject(openalex) || !Array.isArray(openalex.topics)) {
		return null;
	}
	const first: unknown = openalex.topics[0];
	if (
		!isJsonObject(first) ||
		typeof first.name !== "string" ||
		typeof first.field !== "string"
	) {
		return null;
	}
	return { name: first.name, field: first.field };
}

function keywordsOf(openalex: unknown): string[] {
	if (!isJsonObject(openalex) || !Array.isArray(openalex.keywords)) {
		return [];
	}
	return openalex.keywords.filter(
		(keyword): keyword is string => typeof keyword === "string",
	);
}

// Served at any depth
function writeNotFound(page: string) {
	const file = join(page, "404.html");
	const html = readFileSync(file, "utf8");
	writeFileSync(file, html.replace(RELATIVE_ADDRESS, `$1="/${PAGE_PATH}/`));
	// The APIs answer in words
	mkdirSync(join(page, "api"));
	writeFileSync(join(page, "api", "404.html"), "not found");
}

function writeBuild(
	folder: string,
	data: ReturnType<typeof siteData>,
	selected: SelectedFile,
	staging: StagingBuild | null,
	study: Map<string, string> | null,
	local: boolean,
) {
	const page = join(folder, PAGE_PATH);
	mkdirSync(join(page, MONTHS_FOLDER), { recursive: true });
	for (const file of PAGE_FILES) {
		cpSync(join(SITE_FOLDER, file), join(page, file));
	}
	for (const pageFolder of PAGE_FOLDERS) {
		cpSync(join(SITE_FOLDER, pageFolder), join(page, pageFolder), {
			recursive: true,
		});
	}
	// Version kept files, dependencies first
	versionReferences(page, "katex/katex.min.css", CSS_REFERENCE);
	versionReferences(page, "style.css", CSS_REFERENCE);
	versionReferences(page, "app.js", SCRIPT_REFERENCE);
	versionReferences(page, "index.html", HTML_REFERENCE);
	versionReferences(page, "404.html", HTML_REFERENCE);
	writeNotFound(page);
	if (staging !== null) {
		markStaging(join(page, "index.html"), staging);
	}
	// Owner's copy: paths go up
	const html = readFileSync(join(page, "index.html"), "utf8");
	mkdirSync(join(page, OWNER_FOLDER));
	writeFileSync(
		join(page, OWNER_FOLDER, "index.html"),
		html
			.replace(SELECTED_PRELOAD, "")
			.replace(RELATIVE_ADDRESS, '$1="../')
			.replace("</head>", OWNER_MANIFEST_LINK)
			.replace(OWNER_PAGE_CLASS.from, OWNER_PAGE_CLASS.to),
	);
	// Scope limited to owner's folder
	cpSync(join(SITE_FOLDER, "sw.js"), join(page, OWNER_FOLDER, "sw.js"));
	writeFileSync(join(page, INDEX_PATH), JSON.stringify(data.index));
	writeFileSync(join(page, SELECTED_PATH), JSON.stringify(selected));
	const lines: MonthLine[] = [];
	data.months.forEach((json, name) => {
		writeFileSync(join(page, "data", name), json);
		const month: { lines: MonthLine[] } = JSON.parse(json);
		lines.push(...month.lines);
	});
	writeFileSync(join(page, SEARCH_PATH), JSON.stringify(searchFile(lines)));
	const first = new Set(
		data.index.days.slice(0, FIRST_DAYS).map((day) => day.date),
	);
	const newest: NewestFile = {
		lines: lines.filter((line) => first.has(line.date)),
	};
	writeFileSync(join(page, NEWEST_PATH), JSON.stringify(newest));
	mkdirSync(join(page, DIGESTS_FOLDER));
	digestFiles(data).forEach((text, name) => {
		writeFileSync(join(page, DIGESTS_FOLDER, name), text);
	});
	study?.forEach((text, path) => {
		mkdirSync(join(page, dirname(path)), { recursive: true });
		writeFileSync(join(page, path), text);
	});
	writeFileSync(join(folder, "_redirects"), REDIRECTS);
	if (staging !== null) {
		writeFileSync(join(folder, "_headers"), STAGING_HEADERS);
		writeFileSync(join(folder, "robots.txt"), STAGING_ROBOTS);
		return;
	}
	writeFileSync(join(page, SITEMAP_FILE), SITEMAP);
	writeFileSync(join(folder, "_headers"), local ? LOCAL_HEADERS : HEADERS);
	writeFileSync(join(folder, "robots.txt"), ROBOTS);
}

function markStaging(file: string, staging: StagingBuild) {
	const html = readFileSync(file, "utf8");
	const strip =
		'<div class="staging-strip" role="note" style="padding: 4px 12px; font-size: 13px; ' +
		'background: var(--warning-tint); color: var(--text); border-bottom: 2px solid var(--warning-bar)">' +
		`Staging · develop ${staging.commit.slice(0, 7)}</div>`;
	const marked = html
		.replace("<title>", "<title>Staging · ")
		.replace(/<body([^>]*)>/, `<body$1>\n${strip}`);
	if (!marked.includes("<title>Staging · ") || !marked.includes(strip)) {
		throw new BuildFailure(
			"site/index.html has no <title> and <body> to mark as staging",
		);
	}
	writeFileSync(file, marked);
}

const API_KEY_PREFIX = "sk-ant-";

function fileHoldingApiKey(folder: string): string | null {
	const found = readdirSync(folder, { recursive: true, withFileTypes: true });
	for (const entry of found) {
		if (!entry.isFile()) continue;
		const file = join(entry.parentPath, entry.name);
		if (readFileSync(file).includes(API_KEY_PREFIX)) {
			return relative(folder, file);
		}
	}
	return null;
}

const HANZI_FOLDER = fileURLToPath(new URL("../lib/hanzi/", import.meta.url));
const HANZI_WRITER_DATA = dirname(
	fileURLToPath(import.meta.resolve("hanzi-writer-data/package.json")),
);
const HANZI_WRITER = dirname(
	fileURLToPath(import.meta.resolve("hanzi-writer/package.json")),
);
const STUDY_LICENCES: Record<string, string> = {
	"arphic.txt": join(HANZI_WRITER_DATA, "ARPHICPL.TXT"),
	"make-me-a-hanzi.txt": join(HANZI_FOLDER, "COPYING"),
	"lgpl-3.0.txt": join(HANZI_FOLDER, "LGPL"),
	"gpl-3.0.txt": join(HANZI_FOLDER, "GPL"),
	"hanzi-writer.txt": join(HANZI_WRITER, "LICENSE"),
};
// Ideographic description characters
const DESCRIPTION_MARK = /[⿰-⿿㇯？]/u;

// Lazy cache of Hanzi rows
let dictionaryRows: Map<string, CharDictionaryRow> | null = null;
function dictionaryRow(character: string): CharDictionaryRow | null {
	if (dictionaryRows === null) {
		dictionaryRows = new Map();
		const text = readFileSync(join(HANZI_FOLDER, "dictionary.txt"), "utf8");
		for (const line of text.split("\n")) {
			if (line !== "") {
				const row: CharDictionaryRow = JSON.parse(line);
				dictionaryRows.set(row.character, row);
			}
		}
	}
	return dictionaryRows.get(character) ?? null;
}

function characterDrawing(character: string): CharDrawing | null {
	try {
		return JSON.parse(
			readFileSync(join(HANZI_WRITER_DATA, `${character}.json`), "utf8"),
		);
	} catch (error) {
		if (errorCode(error) === "ENOENT") {
			return null;
		}
		throw error;
	}
}

function characterParts(row: CharDictionaryRow | null): CharPart[] {
	if (row === null) {
		return [];
	}
	const parts: CharPart[] = [];
	for (const component of row.decomposition) {
		if (DESCRIPTION_MARK.test(component)) {
			continue;
		}
		const part: CharPart = { character: component };
		const own = dictionaryRow(component);
		if (own !== null) {
			part.pinyin = own.pinyin;
			if (own.definition !== undefined) {
				part.definition = own.definition;
			}
		}
		if (row.etymology?.semantic === component) {
			part.role = "semantic";
		} else if (row.etymology?.phonetic === component) {
			part.role = "phonetic";
		}
		parts.push(part);
	}
	return parts;
}

export function wordsPath(entryId: string): string {
	const hash = createHash("sha256").update(entryId, "utf8").digest("hex");
	return `${STUDY_FOLDER}/words/${hash.slice(0, 16)}.json`;
}

function studiesIn(studyText: string): { id: string; study: JsonObject }[] {
	const studies: { id: string; study: JsonObject }[] = [];
	const lines = studyText.split("\n");
	for (let k = 0; k < lines.length; k++) {
		if (lines[k] === "") {
			continue;
		}
		let study: unknown;
		try {
			study = JSON.parse(lines[k] ?? "");
		} catch {
			study = null;
		}
		if (
			!isJsonObject(study) ||
			typeof study.id !== "string" ||
			!Array.isArray(study.title) ||
			!Array.isArray(study.description)
		) {
			throw new BuildFailure(`line ${k + 1} of the study file isn't a study`);
		}
		studies.push({ id: study.id, study: study });
	}
	return studies;
}

function wordCharacters(study: JsonObject, into: Set<string>) {
	for (const field of [study.title, study.description]) {
		if (!Array.isArray(field)) {
			continue;
		}
		for (const piece of field) {
			if (isJsonObject(piece) && "syllables" in piece) {
				for (const character of String(piece.text)) {
					if (/^\p{Script=Han}$/u.test(character)) {
						into.add(character);
					}
				}
			}
		}
	}
}

export function studyFiles(studyText: string): Map<string, string> {
	const files = new Map<string, string>();
	const characters = new Set<string>();
	for (const { id, study } of studiesIn(studyText)) {
		files.set(wordsPath(id), JSON.stringify(study));
		wordCharacters(study, characters);
	}
	for (const character of characters) {
		const row = dictionaryRow(character);
		const file: CharFile = {
			character: character,
			drawing: characterDrawing(character),
			dictionary: row,
			parts: characterParts(row),
		};
		files.set(charFilePath(character), JSON.stringify(file));
	}
	for (const [name, source] of Object.entries(STUDY_LICENCES)) {
		files.set(`${STUDY_FOLDER}/licences/${name}`, readFileSync(source, "utf8"));
	}
	return files;
}

function build(
	digestsFile: string,
	outputFolder: string,
	staging: StagingBuild | null = null,
	studyFile: string | null = null,
	local = false,
): string {
	if (staging !== null && !COMMIT_ID.test(staging.commit)) {
		throw new BuildFailure(
			`--staging takes a commit id (7 to 40 hex digits), not ${JSON.stringify(staging.commit)}`,
		);
	}
	let text: string;
	try {
		text = readFileSync(digestsFile, "utf8");
	} catch (error) {
		throw new BuildFailure(`can't read ${digestsFile} (${errorCode(error)})`);
	}
	let data: ReturnType<typeof siteData>;
	try {
		data = siteData(text);
	} catch (error) {
		if (error instanceof UnloadedLine) {
			throw new BuildFailure(
				`line ${error.line} of ${digestsFile} ${error.problem}`,
			);
		}
		throw error;
	}
	const selected = readSelected(digestsFile);
	for (const built of ["app.js", "sw.js"]) {
		if (!existsSync(join(SITE_FOLDER, built))) {
			throw new BuildFailure(
				`site/${built} doesn't exist: run pnpm run build first`,
			);
		}
	}
	let study: Map<string, string> | null = null;
	if (studyFile !== null) {
		let studyText: string;
		try {
			studyText = readFileSync(studyFile, "utf8");
		} catch (error) {
			throw new BuildFailure(`can't read ${studyFile} (${errorCode(error)})`);
		}
		study = studyFiles(studyText);
		for (const day of data.index.days) {
			for (const entry of day.entries) {
				const words = wordsPath(entry.id);
				if (study.has(words)) {
					entry.study = words;
				}
			}
		}
	}

	const target = resolve(outputFolder);
	const suffix = randomBytes(8).toString("hex");
	const fresh = join(dirname(target), `.${basename(target)}.${suffix}.new`);
	const old = join(dirname(target), `.${basename(target)}.${suffix}.old`);
	try {
		writeBuild(fresh, data, selected, staging, study, local);
	} catch (error) {
		rmSync(fresh, { recursive: true, force: true });
		if (error instanceof BuildFailure) throw error;
		throw new BuildFailure(`couldn't write the build (${errorCode(error)})`);
	}
	// Refuse builds containing API keys
	const leaked = fileHoldingApiKey(fresh);
	if (leaked !== null) {
		rmSync(fresh, { recursive: true, force: true });
		throw new BuildFailure(`${leaked} holds an Anthropic API key`);
	}
	let movedAside = false;
	try {
		if (existsSync(target)) {
			renameSync(target, old);
			movedAside = true;
		}
		renameSync(fresh, target);
	} catch (error) {
		const failure = `couldn't move the build into ${outputFolder} (${errorCode(error)})`;
		rmSync(fresh, { recursive: true, force: true });
		if (movedAside) {
			try {
				renameSync(old, target);
			} catch (restoreError) {
				throw new BuildFailure(
					`${failure}, and couldn't move the earlier build back from ${old} (${errorCode(restoreError)})`,
				);
			}
		}
		throw new BuildFailure(failure);
	}
	rmSync(old, { recursive: true, force: true });
	let built = `built ${outputFolder}: ${data.index.days.length} days in ${data.months.size} month files`;
	if (study !== null) {
		const studied = data.index.days
			.flatMap((day) => day.entries)
			.filter((entry) => entry.study !== undefined);
		built += `, ${studied.length} studied entries`;
	}
	return built;
}

function main(args: string[]) {
	let staging: StagingBuild | null = null;
	let studyFile: string | null = null;
	let local = false;
	let rest = args;
	while (rest[0] === "--local") {
		local = true;
		rest = rest.slice(1);
	}
	while (rest[0] === "--staging" || rest[0] === "--study") {
		const value = rest[1];
		if (value === undefined) {
			break;
		}
		if (rest[0] === "--staging") {
			staging = { commit: value };
		} else {
			studyFile = value;
		}
		rest = rest.slice(2);
	}
	const digestsFile = rest[0];
	const outputFolder = rest[1];
	if (
		rest.length !== 2 ||
		digestsFile === undefined ||
		outputFolder === undefined
	) {
		console.error(
			"usage: node scripts/deploy/build-site.ts [--local] [--staging <commit>] [--study <study file>] <digests file> <output folder>",
		);
		process.exitCode = 1;
		return;
	}
	try {
		console.log(build(digestsFile, outputFolder, staging, studyFile, local));
	} catch (error) {
		if (!(error instanceof BuildFailure)) {
			throw error;
		}
		console.error(`build-site.ts: ${error.message}`);
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	main(process.argv.slice(2));
}
