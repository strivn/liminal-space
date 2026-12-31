import { createHash } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type {
	Browser,
	BrowserContext,
	BrowserContextOptions,
	Page,
	Route,
} from "@playwright/test";
import { expect } from "@playwright/test";
import { test as base, createBdd } from "playwright-bdd";
import { build } from "../../scripts/deploy/build-site.ts";
import { daysBefore, jakartaToday } from "../../scripts/lib/run-date.ts";
import type { ReadChange, TagsChange } from "../../shared/owner-protocol.ts";
import type { Study } from "../../shared/study-protocol.ts";
import { PHONE_QUERY } from "../../site/page/phone.ts";
import { SITE_ORIGIN } from "../fixtures/worker-in-node.ts";
import type { Cloud } from "../support/cloud.ts";
import {
	pushEntries,
	startCloud,
	startWorker,
	stopCloud,
	syncEnv,
} from "../support/cloud.ts";
import { ownerToken, postToSite } from "../support/owner.ts";
import { borrowProfile, returnProfile } from "../support/profiles.ts";
import { runScript as runInThread } from "../support/run-script.ts";
import {
	preparedFolder,
	type SiteWorker,
	startSiteWorker,
} from "../support/site-worker.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");

export const PUBLIC_PAGE = `${SITE_ORIGIN}/liminal-space/`;
export const OWNER_PAGE = `${SITE_ORIGIN}/liminal-space/owner/`;

export type Reader = "owner" | "visitor";

export type Paper = {
	id: string;
	type: "paper";
	title: string;
	authors: string[];
	published: string;
	source: string;
	url: string;
	abstract: string;
	venue?: string;
	venue_source?: string;
	camera_ready?: { url: string; venue: string; from: string; doi?: string };
	openalex: {
		topics: { name: string; field: string; score: number }[];
		keywords: string[];
	};
};

export type ChineseEntry = {
	entry: {
		id: string;
		type: "news";
		title: string;
		published: string;
		source: string;
		url: string;
	};
	study: Study;
};

export const OPENALEX_TOPIC = "Reinforcement learning";

export type World = {
	dir: string;
	today: string;
	yesterday: string;
	days: Map<string, Paper[]>;
	newsDays: string[];
	chinese: ChineseEntry | null;
	// Hover time in milliseconds
	hoveredAt: number;
	// Used instead of `days`
	digestsFile: string | null;
	pendingReads: ReadChange[];
	pendingTags: TagsChange[];
	cloud: Cloud;
	server: http.Server;
	siteWorker: SiteWorker | null;
	// The folder the Worker serves
	site: string;
	siteBuilt: boolean;
	contexts: Map<Reader, BrowserContext>;
	pages: Map<Reader, Page>;
	errors: string[];
	ownerSignedIn: boolean;
	signedOutRequests: Set<string>;
	// Owner routes that cannot save
	brokenSaves: Set<string>;
	digestsDown: boolean;
	// Set by a scenario
	allowServiceWorkers: boolean;
	// null for the project's own
	windowWidth: number | null;
	windowHeight: number;
	requested: string[];
	openRequests: Set<Promise<void>>;
	// What "it" refers to
	paper: Paper | null;
	// Its top in the window
	paperTop: number | null;
	// What "that day" refers to
	day: string | null;
	// Never reuse its browser profile
	ownProfile: boolean;
	// Run on each new context
	contextSetups: ((context: BrowserContext) => Promise<void>)[];
	closers: (() => Promise<void>)[];
	outsideImages: Map<string, Buffer>;
};

export const FIRST_SENTENCE = "We measure the loss on a held-out set.";
export const SECOND_SENTENCE = "It falls as the data grows.";

// `day` keeps ids apart
export function paperOn(date: string, day: number, n: number): Paper {
	const number = `2610.${String(day * 1000 + n).padStart(5, "0")}`;
	return {
		id: `arxiv:${number}`,
		type: "paper",
		title: `Paper ${n} of ${date}`,
		authors: ["Yann LeCun"],
		published: date,
		source: "arXiv Machine Learning",
		url: `https://arxiv.org/abs/${number}`,
		abstract: `${FIRST_SENTENCE} ${SECOND_SENTENCE}`,
		openalex: {
			topics: [{ name: OPENALEX_TOPIC, field: "Computer Science", score: 0.9 }],
			keywords: [],
		},
	};
}

export function paperByDoi(
	date: string,
	day: number,
	n: number,
	fields: Pick<Paper, "id" | "source" | "url" | "venue">,
): Paper {
	return { ...paperOn(date, day, n), ...fields };
}

function twoMonthsBefore(date: string): string {
	const [year, month, day] = date.split("-").map(Number);
	const first = new Date(Date.UTC(Number(year), Number(month) - 3, 1));
	const lastDay = new Date(
		Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
	).getUTCDate();
	first.setUTCDate(Math.min(Number(day), lastDay));
	return first.toISOString().slice(0, 10);
}

export function dateOf(world: World, day: string): string {
	if (day === "today") return world.today;
	if (day === "yesterday") return world.yesterday;
	return twoMonthsBefore(world.today);
}

export function nthPaper(world: World, date: string, n: number): Paper {
	const paper = world.days.get(date)?.[n - 1];
	if (paper === undefined) {
		throw new Error(`${date} has no paper ${n}`);
	}
	return paper;
}

function newsOn(date: string) {
	const url = `https://news.example.com/${date}`;
	return {
		id: `url:${url}`,
		type: "news",
		title: `News of ${date}`,
		published: date,
		source: "Example News",
		url: url,
	};
}

function seededDigests(world: World): string {
	const file = path.join(world.dir, "digests.js");
	const news = world.newsDays.map((date) => [date, [newsOn(date)]] as const);
	const lines = [...world.days.entries(), ...news]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([date, entries]) => {
			const listed: object[] = [...entries];
			if (world.chinese !== null && date === world.today) {
				listed.push(world.chinese.entry);
			}
			return `digest(${JSON.stringify({ date, entries: listed })});`;
		});
	fs.writeFileSync(file, `${lines.join("\n")}\n`);
	return file;
}

export async function runScript(
	world: World,
	script: string,
	args: string[],
	env: Record<string, string> = {},
): Promise<string> {
	const done = await runInThread(path.join(ROOT, "scripts", script), args, {
		...syncEnv(world.cloud),
		LIMINAL_CACHE: path.join(world.dir, "cache"),
		...env,
	});
	expect(done.code, `${script}: ${done.stderr}`).toBe(0);
	return done.stdout;
}

function studyFileOf(world: World): string | null {
	if (world.chinese === null) return null;
	const file = path.join(world.dir, "study.jsonl");
	fs.writeFileSync(file, `${JSON.stringify(world.chinese.study)}\n`);
	return file;
}

// Files a build reads
function buildInputs(digestsFile: string, studyFile: string | null): string[] {
	const folder = path.dirname(digestsFile);
	const inputs = fs.readdirSync(folder, { withFileTypes: true });
	const files = inputs
		.filter((input) => input.isFile())
		.map((input) => path.join(folder, input.name));
	return studyFile === null ? files : [...files, studyFile];
}

// Same entries, same site
const builtSites = new Map<string, string>();

function builtSite(world: World, digestsFile: string): string {
	const studyFile = studyFileOf(world);
	const hash = createHash("sha256");
	for (const file of buildInputs(digestsFile, studyFile))
		hash.update(path.basename(file)).update(fs.readFileSync(file));
	const key = hash.digest("hex");
	const known = builtSites.get(key);
	if (known !== undefined) return known;
	const outputFolder = path.join(
		fs.mkdtempSync(path.join(preparedFolder(), "site-")),
		"dist",
	);
	build({
		digestsFile,
		outputFolder,
		studyFile,
		stagingCommit: null,
		local: false,
	});
	builtSites.set(key, outputFolder);
	return outputFolder;
}

export async function ensureSite(world: World): Promise<void> {
	if (world.siteBuilt) {
		return;
	}
	const running = world.cloud.starting !== null;
	const digests = world.digestsFile ?? seededDigests(world);
	world.site = builtSite(world, digests);
	await startWorker(world.cloud);
	if (running && world.siteWorker !== null) {
		await world.siteWorker.serve(world.site);
		world.cloud.workerUrl = await world.siteWorker.origin();
	}
	if (world.digestsFile === null) {
		await pushEntries(world.cloud, fs.readFileSync(digests, "utf8"));
	}
	world.siteBuilt = true;
	const answers = await Promise.all(
		world.pendingReads.map((change) =>
			postToSite(world.cloud, "/liminal-space/api/owner/read", change),
		),
	);
	for (const [index, answer] of answers.entries()) {
		expect(
			answer.status,
			`saving the read mark of ${world.pendingReads[index]?.id}`,
		).toBe(200);
	}
	const tagged = await Promise.all(
		world.pendingTags.map((change) =>
			postToSite(world.cloud, "/liminal-space/api/owner/tags", change),
		),
	);
	for (const [index, answer] of tagged.entries()) {
		expect(
			answer.status,
			`saving the tag of ${world.pendingTags[index]?.id}`,
		).toBe(200);
	}
}

async function contextFor(
	world: World,
	browser: Browser,
	reader: Reader,
): Promise<BrowserContext> {
	const known = world.contexts.get(reader);
	if (known !== undefined) {
		return known;
	}
	const options: BrowserContextOptions = {};
	// Otherwise the config blocks them
	if (world.allowServiceWorkers) options.serviceWorkers = "allow";
	if (world.windowWidth !== null) {
		options.viewport = { width: world.windowWidth, height: world.windowHeight };
	}
	const alone =
		world.ownProfile ||
		world.contextSetups.length > 0 ||
		Object.keys(options).length > 0;
	const context = alone
		? await browser.newContext(options)
		: await borrowProfile(browser);
	let token: string | null = null;
	if (reader === "owner") {
		token = await ownerToken(world.cloud);
	}
	const answerFromWorker = async (route: Route): Promise<void> => {
		const request = route.request();
		const url = new URL(request.url());
		world.requested.push(url.pathname);
		const headers: Record<string, string> = { ...request.headers() };
		if (token !== null && world.ownerSignedIn) {
			headers["cf-access-jwt-assertion"] = token;
			headers.cookie = `CF_Authorization=${token}`;
		} else if (token !== null) {
			world.signedOutRequests.add(request.url());
		}
		const worker = world.siteWorker;
		if (worker === null || world.cloud.workerUrl === null) {
			throw new Error("the page asked for a file before the Worker started");
		}
		const owned = url.pathname.split("/api/owner/")[1];
		if (request.method() === "POST" && world.brokenSaves.has(owned ?? "")) {
			// Expected refusal, like signed-out
			world.signedOutRequests.add(request.url());
			await route.fulfill({ status: 500 });
			return;
		}
		if (world.digestsDown && url.pathname.endsWith("/data/index.json")) {
			world.signedOutRequests.add(request.url());
			await route.fulfill({ status: 500 });
			return;
		}
		const address = world.cloud.workerUrl + url.pathname + url.search;
		const body = request.postDataBuffer();
		const answer = await worker.fetch(
			address,
			body === null
				? { method: request.method(), headers }
				: { method: request.method(), headers, body: Uint8Array.from(body) },
		);
		const bytes = Buffer.from(await answer.arrayBuffer());
		await route.fulfill({
			status: answer.status,
			headers: Object.fromEntries(answer.headers),
			body: bytes,
		});
	};
	await context.route(`${SITE_ORIGIN}/**`, (route) => {
		const answering: Promise<void> = answerFromWorker(route).finally(() =>
			world.openRequests.delete(answering),
		);
		world.openRequests.add(answering);
		return answering;
	});
	await context.route(
		(url) => world.outsideImages.has(url.href),
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "image/png",
				body: world.outsideImages.get(route.request().url()) ?? "",
			}),
	);
	for (const setUp of world.contextSetups) {
		await setUp(context);
	}
	world.contexts.set(reader, context);
	return context;
}

export async function openPage(
	world: World,
	browser: Browser,
	reader: Reader,
	opening: "papers" | "news" | "own" = "papers",
): Promise<Page> {
	await ensureSite(world);
	const context = await contextFor(world, browser, reader);
	const page = await context.newPage();
	page.on("console", (message) => {
		// Signed-out refusals are expected
		const refused =
			message.text().startsWith("Failed to load resource") &&
			world.signedOutRequests.has(message.location().url);
		if (message.type() === "error" && !refused) {
			world.errors.push(`${reader}: ${message.text()}`);
		}
	});
	page.on("pageerror", (error) => {
		world.errors.push(`${reader}: ${error.message}`);
	});
	let address = OWNER_PAGE;
	if (reader === "visitor")
		address = opening === "own" ? PUBLIC_PAGE : `${PUBLIC_PAGE}#${opening}`;
	const response = await page.goto(address);
	// Policy violations reach After hook
	expect(
		response?.headers()["content-security-policy"],
		"the page's Content-Security-Policy",
	).toContain("default-src 'none'");
	if (opening !== "own" && !world.digestsDown)
		await expect(page.locator("article.entry:visible").first()).toBeVisible();
	world.pages.set(reader, page);
	return page;
}

export async function pageOf(
	world: World,
	browser: Browser,
	reader: Reader,
): Promise<Page> {
	return world.pages.get(reader) ?? openPage(world, browser, reader);
}

export async function isPhone(page: Page): Promise<boolean> {
	return page.evaluate((query) => matchMedia(query).matches, PHONE_QUERY);
}

export async function reload(page: Page): Promise<void> {
	await page.reload();
	await expect(page.locator("article.entry:visible").first()).toBeVisible();
}

export const test = base.extend<{ world: World }>({
	world: async ({ viewport }, use) => {
		if (viewport === null) {
			throw new Error("the project sets no window size");
		}
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "liminal-e2e-"));
		const { cloud, server } = await startCloud();
		const emptySite = path.join(dir, "empty-site");
		fs.mkdirSync(emptySite);
		const today = jakartaToday();
		const world: World = {
			dir,
			today,
			yesterday: daysBefore(today, 1),
			days: new Map(),
			newsDays: [],
			chinese: null,
			hoveredAt: 0,
			digestsFile: null,
			pendingReads: [],
			pendingTags: [],
			cloud,
			server,
			siteWorker: null,
			site: emptySite,
			siteBuilt: false,
			contexts: new Map(),
			pages: new Map(),
			errors: [],
			ownerSignedIn: true,
			signedOutRequests: new Set(),
			brokenSaves: new Set(),
			digestsDown: false,
			allowServiceWorkers: false,
			windowWidth: null,
			windowHeight: viewport.height,
			requested: [],
			openRequests: new Set(),
			paper: null,
			paperTop: null,
			day: null,
			ownProfile: false,
			contextSetups: [],
			closers: [],
			outsideImages: new Map(),
		};
		cloud.launch = async (bindings) => {
			const database = path.join(dir, "database");
			const worker = await startSiteWorker(bindings, world.site, database);
			world.siteWorker = worker;
			return {
				url: await worker.origin(),
				db: worker.db,
				close: worker.close,
			};
		};
		await use(world);
		for (const context of world.contexts.values()) {
			await returnProfile(context);
		}
		await Promise.allSettled(world.openRequests);
		for (const close of world.closers) {
			await close();
		}
		await stopCloud(cloud, server);
		fs.rmSync(dir, { recursive: true, force: true });
	},
});

export const { Given, When, Then, After } = createBdd(test);

After(async ({ world }) => {
	expect(world.errors, "errors the pages logged").toEqual([]);
});
