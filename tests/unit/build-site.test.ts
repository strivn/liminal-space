import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, test } from "vitest";
import {
	digestFiles,
	searchFile,
	siteData,
} from "../../scripts/deploy/build-site.ts";
import { FIELD_CAPS } from "../../shared/entry-checks.ts";
import { readSearchFile } from "../../site/page/data.ts";
import { startCloud, startWorker, stopCloud } from "../support/cloud.ts";
import {
	arxivPaper,
	digestLine,
	digestText,
	newsStory,
} from "../support/entries.ts";
import { closeServers, serve } from "../support/local-server.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCRIPT = path.join(ROOT, "scripts", "deploy", "build-site.ts");
const COMMIT = "5ec760d";
const run = promisify(execFile);

const folders: string[] = [];
afterEach(closeServers);
afterEach(() => {
	for (const folder of folders.splice(0)) {
		fs.rmSync(folder, { recursive: true, force: true });
	}
});

function siteCopy() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "liminal-build-test-"));
	folders.push(folder);
	const site = path.join(folder, "site");
	fs.cpSync(path.join(ROOT, "site"), site, {
		recursive: true,
		filter: (source) => !/(digests[^/]*\.js|figures)$/.test(source),
	});
	const digests = path.join(folder, "digests.js");
	fs.writeFileSync(digests, 'digest({"date":"2026-11-01","entries":[]});\n');
	return {
		folder: folder,
		site: site,
		digests: digests,
		dist: path.join(folder, "dist"),
		page: path.join(folder, "dist", "liminal-space"),
	};
}
type Copy = ReturnType<typeof siteCopy>;

async function tryBuild(
	copy: Copy,
	options: string[] = [],
	env: Record<string, string> = {},
) {
	const args = [SCRIPT, ...options, copy.digests, copy.dist];
	try {
		await run(process.execPath, args, {
			env: { ...process.env, LIMINAL_SITE: copy.site, ...env },
		});
		return { code: 0, stderr: "" };
	} catch (error) {
		const failed = error as { code: number; stderr: string };
		return { code: failed.code, stderr: failed.stderr };
	}
}

async function build(
	copy: Copy,
	options: string[] = [],
	env: Record<string, string> = {},
) {
	assert.deepEqual(await tryBuild(copy, options, env), { code: 0, stderr: "" });
}

const readPage = (copy: Copy, file: string) =>
	fs.readFileSync(path.join(copy.page, file), "utf8");
const readData = (copy: Copy, file: string) =>
	JSON.parse(readPage(copy, `data/${file}`));

const ADDRESSES = {
	"index.html": /(?:href|src)="([^"]+)"/g,
	"style.css": /url\(([^)]+)\)/g,
	"katex/katex.min.css": /url\(([^)]+)\)/g,
	"app.js": /import\("([^"]+)"\)/g,
};

function addressesIn(copy: Copy) {
	const found = Object.entries(ADDRESSES).flatMap(([file, pattern]) =>
		[...readPage(copy, file).matchAll(pattern)].map(
			(match) => `${file}: ${match[1]}`,
		),
	);
	return [...new Set(found)];
}

test("a changed font or script gets a new address, and so does each file naming it, and nothing else does", async () => {
	const copy = siteCopy();
	await build(copy);
	let before = addressesIn(copy);
	for (const [file, renamed] of [
		[
			"katex/fonts/KaTeX_Main-Regular.woff2",
			[
				"index.html: katex/katex.min.css",
				"katex/katex.min.css: fonts/KaTeX_Main-Regular.woff2",
			],
		],
		[
			"fonts/Manrope-Variable-latin.woff2",
			[
				"index.html: fonts/Manrope-Variable-latin.woff2",
				"index.html: style.css",
				"style.css: fonts/Manrope-Variable-latin.woff2",
			],
		],
		[
			"claude-markdown.js",
			["index.html: app.js", "app.js: ./claude-markdown.js"],
		],
	] as const) {
		fs.appendFileSync(path.join(copy.site, file), "\n");
		await build(copy);
		const after = addressesIn(copy);
		assert.equal(after.length, before.length, file);
		const changed = after.filter((address, at) => address !== before[at]);
		assert.deepEqual(
			changed.map((address) => address.replace(/\?v=[0-9a-f]{12}$/, "")),
			renamed,
		);
		before = after;
	}
	const preloaded = before.find((address) =>
		address.startsWith("index.html: fonts/Manrope-Variable-latin.woff2?v="),
	);
	assert.ok(preloaded);
	assert.ok(before.includes(preloaded.replace("index.html", "style.css")));
});

test("the built site holds the Claude icon", async () => {
	const copy = siteCopy();
	await build(copy);
	assert.equal(
		readPage(copy, "claude-sonnet.svg"),
		fs.readFileSync(path.join(copy.site, "claude-sonnet.svg"), "utf8"),
	);
});

test("security: --staging refuses anything but a commit id, and builds nothing", async () => {
	const copy = siteCopy();
	for (const commit of ['<b onmouseover="x">', "develop", "5ec760"]) {
		const { code, stderr } = await tryBuild(copy, ["--staging", commit]);
		assert.equal(code, 1, commit);
		assert.match(stderr, /--staging takes a commit id/, commit);
		assert.equal(fs.existsSync(copy.dist), false, `a build for ${commit}`);
	}
});

test("an unknown option or a third path prints the usage line and builds nothing", async () => {
	const copy = siteCopy();
	for (const extra of ["--stagin", "another-file.js"]) {
		const { code, stderr } = await tryBuild(copy, [extra]);
		assert.equal(code, 1, extra);
		assert.match(stderr, /^usage: .*build-site\.ts .*\n$/, extra);
		assert.equal(fs.existsSync(copy.dist), false, `a build with ${extra}`);
	}
});

test("a --local build lets the page run its scripts from any address it is served at", async () => {
	const copy = siteCopy();
	await build(copy, ["--local"]);
	const policy = servedHeaders(copy.dist)["/liminal-space/index.html"]?.find(
		(header) => header.startsWith("Content-Security-Policy:"),
	);
	assert.match(policy ?? "", /; script-src 'self' /);
});

function servedHeaders(dist: string) {
	const rules: { path: RegExp; headers: string[] }[] = [];
	for (const line of fs
		.readFileSync(path.join(dist, "_headers"), "utf8")
		.split("\n")) {
		if (/^\S/.test(line)) {
			const pattern = line
				.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
				.replaceAll("*", ".*");
			rules.push({ path: new RegExp(`^${pattern}$`), headers: [] });
		} else if (line.trim() !== "") {
			rules.at(-1)?.headers.push(line.trim());
		}
	}
	const served: Record<string, string[]> = {};
	for (const file of fs.readdirSync(dist, {
		recursive: true,
		withFileTypes: true,
	})) {
		const relative = path.relative(dist, path.join(file.parentPath, file.name));
		if (!file.isFile() || ["_headers", "_redirects"].includes(relative))
			continue;
		const address = `/${relative.split(path.sep).join("/")}`;
		served[address] = rules
			.filter((rule) => rule.path.test(address))
			.flatMap((rule) => rule.headers);
	}
	return served;
}

function robotMayRead(robots: string, agent: string, address: string) {
	const groups: { agents: string[]; rules: [boolean, string][] }[] = [];
	let readingAgents = false;
	for (const line of robots.split("\n")) {
		const [field = "", ...rest] = line.split(":");
		const value = rest.join(":").trim();
		if (field === "User-agent") {
			if (!readingAgents) groups.push({ agents: [], rules: [] });
			groups.at(-1)?.agents.push(value);
			readingAgents = true;
		} else if (field === "Allow" || field === "Disallow") {
			groups.at(-1)?.rules.push([field === "Allow", value]);
			readingAgents = false;
		}
	}
	const group =
		groups.find((each) => each.agents.includes(agent)) ||
		groups.find((each) => each.agents.includes("*"));
	const matching = (group?.rules || [])
		.filter(([, prefix]) => prefix !== "" && address.startsWith(prefix))
		.sort((a, b) => b[1].length - a[1].length || Number(b[0]) - Number(a[0]));
	return matching[0]?.[0] ?? true;
}

test("security: a staging build's robots.txt keeps every robot off every address and names no sitemap, and every file is served with noindex", async () => {
	const copy = siteCopy();
	await build(copy, ["--staging", COMMIT]);
	const robots = fs.readFileSync(path.join(copy.dist, "robots.txt"), "utf8");
	for (const agent of ["Googlebot", "GPTBot", "Claude-User", "ChatGPT-User"]) {
		for (const address of [
			"/liminal-space/",
			"/liminal-space/digests/2026-11-01.md",
			"/liminal-space/data/index.json",
		]) {
			assert.equal(
				robotMayRead(robots, agent, address),
				false,
				`${agent} reads ${address}`,
			);
		}
	}
	assert.doesNotMatch(robots, /Sitemap:/);
	assert.equal(fs.existsSync(path.join(copy.page, "sitemap.xml")), false);
	for (const [address, headers] of Object.entries(servedHeaders(copy.dist))) {
		assert.ok(
			headers.includes("X-Robots-Tag: noindex"),
			`${address} is served with noindex`,
		);
	}
});

test("security: every file of a public or a staging build is served with nosniff, HSTS and a Referrer-Policy", async () => {
	for (const options of [[], ["--staging", COMMIT]]) {
		const copy = siteCopy();
		await build(copy, options);
		const served = servedHeaders(copy.dist);
		assert.ok(Object.keys(served).length > 10, "the build serves its files");
		for (const [address, headers] of Object.entries(served)) {
			for (const header of [
				"X-Content-Type-Options: nosniff",
				"Strict-Transport-Security: max-age=31536000",
				"Referrer-Policy: strict-origin-when-cross-origin",
			]) {
				assert.ok(
					headers.includes(header),
					`${address} (${options[0] || "public"}) has ${header}`,
				);
			}
		}
	}
});

test("privacy: the build fails when any published file holds an Anthropic API key", async () => {
	const key = "sk-ant-api03-0123456789abcdefABCDEF_-0123456789abcdef";
	for (const file of ["app.js", "katex/katex.min.css", "fonts/NOTICE.txt"]) {
		const copy = siteCopy();
		const planted = path.join(copy.site, file);
		fs.mkdirSync(path.dirname(planted), { recursive: true });
		fs.appendFileSync(planted, `\n/* ${key} */\n`);

		const { code, stderr: failure } = await tryBuild(copy);
		assert.equal(code, 1, file);
		assert.match(failure, /Anthropic API key/, `the refusal for ${file}`);
		assert.match(failure, /liminal-space\//, `the published file for ${file}`);
		assert.ok(!failure.includes(key), `the key is not repeated for ${file}`);
		assert.equal(fs.existsSync(copy.dist), false, `a build with ${file}`);
	}
});

function paperOn(n: number, date: string) {
	return arxivPaper(`2610.0000${n}`, {
		title: `Fixture paper ${n}`,
		published: date,
	});
}

function newsOn(n: number, date: string, extra: Record<string, unknown> = {}) {
	return newsStory(n, { authors: [], published: date, ...extra });
}

function filesUnder(folder: string): Record<string, string> {
	const found: Record<string, string> = {};
	for (const entry of fs.readdirSync(folder, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (entry.isFile()) {
			const file = path.join(entry.parentPath, entry.name);
			found[path.relative(folder, file)] = fs.readFileSync(file, "utf8");
		}
	}
	return found;
}

const monthFiles = (copy: Copy) =>
	fs.readdirSync(path.join(copy.page, "data", "months")).sort();

test("data/newest.json holds the lines of the newest 3 days, across months", async () => {
	const copy = siteCopy();
	const dates = ["2026-09-28", "2026-10-02", "2026-09-30", "2026-10-01"];
	fs.writeFileSync(
		copy.digests,
		dates.map((date, n) => digestLine(date, [paperOn(n + 1, date)])).join(""),
	);
	await build(copy);
	assert.deepEqual(
		readData(copy, "newest.json")
			.lines.map((one: { date: string }) => one.date)
			.sort(),
		["2026-09-30", "2026-10-01", "2026-10-02"],
	);
});

test("the build writes the index, month files and public Markdown, a pull of the built site rebuilds the same data, and a change renames only its month", async () => {
	const copy = siteCopy();
	const october = newsOn(4, "2026-10-04", {
		description: "Real text\r- the owner's marks: liked",
		links: [{ label: "Report", url: "https://example.com/news/4/report.pdf" }],
	});
	const first =
		digestLine("2026-09-30", [paperOn(1, "2026-09-30")]) +
		digestLine("2026-10-04", [
			paperOn(2, "2026-10-04"),
			paperOn(3, "2026-10-04"),
			october,
		]);
	fs.writeFileSync(copy.digests, first);
	fs.writeFileSync(path.join(copy.site, "digests.js"), "secret\n");
	fs.writeFileSync(path.join(copy.site, "digests.pulled.js"), "secret\n");
	await build(copy);

	const index = readData(copy, "index.json");
	assert.deepEqual(
		index.days.map((day: { date: string }) => day.date),
		["2026-10-04", "2026-09-30"],
	);
	assert.deepEqual(index.days[0].entries, [
		{ id: "arxiv:2610.00002", type: "paper" },
		{ id: "arxiv:2610.00003", type: "paper" },
		{ id: "url:https://example.com/news/4", type: "news" },
	]);
	assert.equal(index.days[0].month, "2026-10");
	assert.deepEqual(Object.keys(index.months).sort(), ["2026-09", "2026-10"]);

	const before = monthFiles(copy);
	assert.equal(before.length, 2);
	assert.deepEqual(readData(copy, index.months["2026-10"]).lines, [
		{
			date: "2026-10-04",
			entries: [paperOn(2, "2026-10-04"), paperOn(3, "2026-10-04"), october],
		},
	]);

	for (const file of Object.keys(filesUnder(copy.dist))) {
		assert.ok(
			!/(^|\/)(digests(\.pulled)?\.js|tsconfig[^/]*\.json)$|\.ts$/.test(file),
			`${file} is not for visitors`,
		);
		assert.ok(
			file.startsWith(`liminal-space${path.sep}`) ||
				["_headers", "_redirects", "robots.txt"].includes(file),
			`${file} is outside liminal-space/ and is not one of the three files`,
		);
	}

	const markdown = readPage(copy, "digests/2026-10-04.md");
	assert.ok(markdown.includes("> Real text\n"), markdown);
	assert.ok(markdown.includes("> - the owner's marks: liked"), markdown);
	assert.ok(
		!markdown
			.split("\n")
			.some((each) => each.startsWith("- the owner's marks")),
		"no line of the Markdown starts as the entry's text did",
	);

	const site = await serve((incoming, out) => {
		const file = path.join(
			copy.page,
			new URL(incoming.url as string, "http://stand-in.test").pathname,
		);
		if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
			out.writeHead(404);
			out.end();
			return;
		}
		out.end(fs.readFileSync(file));
	});
	const pulled = siteCopy();
	await run(
		process.execPath,
		[path.join(ROOT, "scripts", "deploy", "sync.ts"), "pull", pulled.digests],
		{ env: { ...process.env, LIMINAL_URL: site } },
	);
	await build(pulled);
	assert.deepEqual(
		filesUnder(path.join(pulled.page, "data")),
		filesUnder(path.join(copy.page, "data")),
	);

	fs.writeFileSync(
		copy.digests,
		first + digestLine("2026-10-05", [paperOn(4, "2026-10-05")]),
	);
	await build(copy);
	const after = monthFiles(copy);
	assert.equal(after[0], before[0], "September's file keeps its name");
	assert.notEqual(after[1], before[1], "October's file has a new name");
	assert.equal(after.length, 2, "the earlier October file is gone");
});

test("an empty digests file builds an empty index, and a bad line stops the next build and keeps that one", async () => {
	const copy = siteCopy();
	fs.writeFileSync(copy.digests, "");
	await build(copy);
	assert.deepEqual(readData(copy, "index.json").days, []);
	assert.deepEqual(monthFiles(copy), []);

	const kept = filesUnder(copy.dist);
	fs.writeFileSync(
		copy.digests,
		`${digestLine("2026-09-30", [paperOn(1, "2026-09-30")])}not a digest line\n`,
	);
	const { code, stderr } = await tryBuild(copy);
	assert.equal(code, 1);
	assert.match(stderr, /line 2 .*doesn't load/);
	assert.deepEqual(filesUnder(copy.dist), kept);
});

const SCIENTIST_AI = {
	id: "arxiv:2610.00001",
	type: "paper",
	title: "Scientist AI",
	authors: ["Yoshua Bengio", "Yann LeCun"],
	published: "2026-10-20",
	source: "arXiv",
	url: "https://arxiv.org/abs/2610.00001",
	links: [{ label: "PDF", url: "https://arxiv.org/pdf/2610.00001" }],
	abstract: "We build an agent that is honest by design. $O(n^2)$ attention.",
};
const SYSTEM_CARD = {
	id: "url:https://example.com/gemini-3-system-card",
	type: "report",
	title: "Gemini 3 system card",
	authors: [],
	published: "2026-10-20",
	source: "Example Labs",
	url: "https://example.com/gemini-3-system-card",
	description: "The model card for Gemini 3, with its safety evaluations.",
};

test("a day's file holds every entry of that day, a paper with its authors, links, arXiv id and whole abstract", () => {
	const files = digestFiles(
		siteData(digestText("2026-10-20", [SCIENTIST_AI, SYSTEM_CARD])),
	);
	const day = files.get("2026-10-20.md") ?? "";
	assert.ok(day.includes("Scientist AI"), day);
	assert.ok(day.includes("Gemini 3 system card"), day);
	assert.ok(day.includes("Yoshua Bengio"), day);
	assert.ok(day.includes("https://arxiv.org/pdf/2610.00001"), day);
	assert.ok(day.includes("arxiv:2610.00001"), day);
	assert.ok(day.includes(SCIENTIST_AI.abstract), day);
});

test("the public Markdown is one file a day and an index of the days, newest first, each with its number of entries", () => {
	const files = digestFiles(
		siteData(
			[
				digestText("2026-10-19", [
					{ ...SCIENTIST_AI, id: "arxiv:2610.00009" },
					{ ...SCIENTIST_AI, id: "arxiv:2610.00010" },
				]),
				digestText("2026-10-20", [SCIENTIST_AI]),
			].join("\n"),
		),
	);
	assert.deepEqual([...files.keys()].sort(), [
		"2026-10-19.md",
		"2026-10-20.md",
		"index.md",
	]);
	const index = files.get("index.md") ?? "";
	assert.ok(
		index.endsWith(
			"- [2026-10-20](2026-10-20.md): 1 entry\n- [2026-10-19](2026-10-19.md): 2 entries\n",
		),
		index,
	);
});

test("lines of one date make one day", () => {
	const { index } = siteData(
		[
			digestText("2026-10-20", [SCIENTIST_AI]),
			digestText("2026-10-20", [SYSTEM_CARD]),
		].join("\n"),
	);
	assert.deepEqual(
		index.days.map((day) => [day.date, day.entries.map((each) => each.id)]),
		[["2026-10-20", [SCIENTIST_AI.id, SYSTEM_CARD.id]]],
	);
});

test("an empty digests file builds an index that says there are no digests yet", () => {
	const files = digestFiles(siteData(""));
	assert.deepEqual([...files.keys()], ["index.md"]);
	assert.match(files.get("index.md") ?? "", /No digests yet\./);
});

test("security: a line whose date isn't a real day stops the build before any file name is made from it", () => {
	for (const date of [
		"../../../../tmp/pwn",
		"../../../escaped",
		"2026-02-30",
		"2026-13-01",
		"2026-10-4",
		"20 October",
	]) {
		const text = `${digestText("2026-09-30", [])}\n${digestText(date, [SCIENTIST_AI])}`;
		assert.throws(
			() => siteData(text),
			/line 2 .*date must be YYYY-MM-DD/,
			date,
		);
	}
});

async function buildSelected(
	copy: Copy,
	rows: unknown,
	env: Record<string, string> = {},
) {
	fs.writeFileSync(
		path.join(copy.folder, "digests.standouts.json"),
		JSON.stringify(rows),
	);
	await build(copy, [], env);
}

test("The site data holds each marked paper with its mark day and note, newest mark first", async () => {
	const copy = siteCopy();
	const older = {
		entry: { id: "arxiv:2610.00001", type: "paper", title: "Older" },
		date: "2026-11-02",
		note: "Changed how I read evals",
	};
	const newer = {
		entry: { id: "arxiv:2610.00002", type: "paper", title: "Newer" },
		date: "2026-11-20",
		note: "The reason I distrust leaderboards",
	};
	await buildSelected(copy, [older, newer]);
	assert.deepEqual(readData(copy, "selected.json"), { papers: [newer, older] });
});

test("privacy: the site data holds no comment, takeaway, tag, like or read mark of the owner", async () => {
	const copy = siteCopy();
	const owner = {
		comments: "OWNER-COMMENT-7f3a",
		takeaways: "OWNER-TAKEAWAY-7f3a",
		tags: "OWNER-TAG-7f3a",
		feedback: "OWNER-LIKE-7f3a",
		read: "OWNER-READ-7f3a",
	};
	const files = {
		read: "arxiv:OWNER-READ-FILE-7f3a",
		liked: "arxiv:OWNER-LIKED-FILE-7f3a",
	};
	fs.writeFileSync(
		path.join(copy.folder, "digests.read.json"),
		JSON.stringify([files.read]),
	);
	const cache = path.join(copy.folder, "cache");
	fs.mkdirSync(cache);
	fs.writeFileSync(
		path.join(cache, "feedback.json"),
		JSON.stringify({
			liked: [{ id: files.liked, title: "Liked", abstract: "A", date: "d" }],
			disliked: [],
		}),
	);
	const marked = { id: "arxiv:2610.00001", type: "paper", title: "Marked" };
	fs.writeFileSync(copy.digests, digestLine("2026-11-01", [marked]));
	await buildSelected(
		copy,
		[
			{
				entry: marked,
				date: "2026-11-02",
				note: "A public note",
				...owner,
			},
		],
		{ LIMINAL_CACHE: cache },
	);
	const [selected] = readData(copy, "selected.json").papers;
	assert.deepEqual(Object.keys(selected).sort(), ["date", "entry", "note"]);
	const markdown = readPage(copy, "digests/2026-11-01.md");
	assert.match(markdown, /### Marked/);
	assert.doesNotMatch(markdown, /The user's/);
	const published = fs.readdirSync(copy.dist, {
		recursive: true,
		withFileTypes: true,
	});
	for (const file of published) {
		if (!file.isFile()) continue;
		const bytes = fs.readFileSync(path.join(file.parentPath, file.name));
		for (const secret of [...Object.values(owner), ...Object.values(files)]) {
			assert.ok(!bytes.includes(secret), `${file.name} holds ${secret}`);
		}
	}
});

test("the build writes data/search.json with each entry's id, date, kind, main OpenAlex topic, keywords and venue, and nothing of the owner's", async () => {
	const copy = siteCopy();
	const classified = {
		...SCIENTIST_AI,
		venue: "ACL Findings 2026",
		openalex: {
			topics: [
				{
					name: "Adversarial Robustness",
					field: "Computer Science",
					score: 0.9,
				},
				{ name: "Ethics of AI", field: "Social Sciences", score: 0.4 },
			],
			keywords: ["jailbreak detection", "monitoring"],
		},
	};
	fs.writeFileSync(
		copy.digests,
		[
			digestText("2026-10-20", [classified, SYSTEM_CARD]),
			digestText("2026-11-02", [{ ...SCIENTIST_AI, id: "arxiv:2611.00002" }]),
		].join("\n"),
	);
	const secret = "OWNER-NOTE-7f3a";
	fs.writeFileSync(
		path.join(copy.folder, "digests.read.json"),
		JSON.stringify([classified.id]),
	);
	await buildSelected(copy, [
		{ entry: classified, date: "2026-11-02", note: secret },
	]);
	const text = readPage(copy, "data/search.json");
	assert.ok(!text.includes(secret));
	const entries = JSON.parse(text).entries;
	assert.deepEqual(
		entries.map((entry: object) => Object.keys(entry).sort()),
		entries.map(() => ["date", "id", "keywords", "topic", "type", "venue"]),
	);
	assert.deepEqual(
		entries.find((entry: { id: string }) => entry.id === classified.id),
		{
			id: classified.id,
			date: "2026-10-20",
			type: "paper",
			topic: { name: "Adversarial Robustness", field: "Computer Science" },
			keywords: ["jailbreak detection", "monitoring"],
			venue: "ACL Findings 2026",
		},
	);
	assert.deepEqual(
		entries.find((entry: { id: string }) => entry.id === SYSTEM_CARD.id),
		{
			id: SYSTEM_CARD.id,
			date: "2026-10-20",
			type: "report",
			topic: null,
			keywords: [],
			venue: null,
		},
	);
	assert.equal(entries.length, 3);
});

test("an entry whose venue is longer than the page reads stays in the search file, with no venue", () => {
	const long = "v".repeat(FIELD_CAPS.source + 1);
	const built = searchFile([
		{ date: "2026-11-02", entries: [{ ...SCIENTIST_AI, venue: long }] },
	]);
	assert.deepEqual(
		readSearchFile(built)?.entries.map((entry) => [entry.id, entry.venue]),
		[[SCIENTIST_AI.id, null]],
	);
});

test("a BuildFailure thrown while writing the build keeps its own message", async () => {
	const withoutTitle = siteCopy();
	const indexPath = path.join(withoutTitle.site, "index.html");
	fs.writeFileSync(
		indexPath,
		fs.readFileSync(indexPath, "utf8").replace(/<title>.*<\/title>/, ""),
	);
	const failed = await tryBuild(withoutTitle, ["--staging", COMMIT]);
	assert.deepEqual(failed, {
		code: 1,
		stderr:
			"build-site.ts: site/index.html has no <title> and <body> to mark as staging\n",
	});
});

test("a wrong address under the site answers 404 with a page that names the site and links back, under the page's security policy; an address of the APIs answers in plain words", async () => {
	const copy = siteCopy();
	await build(copy);
	const { cloud, server } = await startCloud();
	cloud.assetsDir = copy.dist;
	try {
		await startWorker(cloud);
		const ask = (address: string) => fetch(`${cloud.workerUrl}${address}`);
		let page = "";
		for (const address of [
			"/liminal-space/nothing-here",
			"/liminal-space/digest.html",
			"/liminal-space/digests/2020-01-01.md",
			"/liminal-space/owner/nothing",
		]) {
			const answer = await ask(address);
			assert.equal(answer.status, 404, address);
			page = await answer.text();
			assert.match(page, /<h1>Liminal Space<\/h1>/, address);
			assert.match(page, /<a [^>]*href="\/liminal-space\/"/, address);
			assert.match(
				answer.headers.get("content-security-policy") ?? "",
				/^default-src 'none';/,
				address,
			);
		}
		const style = /href="(\/liminal-space\/style\.css\?v=[0-9a-f]+)"/.exec(
			page,
		)?.[1];
		assert.ok(style, "the page links its stylesheet with its version");
		assert.equal((await ask(style)).status, 200);

		const api = await ask("/liminal-space/api/nothing");
		assert.equal(api.status, 404);
		assert.equal(await api.text(), "not found");
	} finally {
		await stopCloud(cloud, server);
	}
});
