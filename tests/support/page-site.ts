import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import {
	FIRST_DAYS,
	type IndexDay,
	type SiteIndex,
} from "../../shared/site-data-shape.ts";
import { PHONE_QUERY } from "../../site/page/phone.ts";
import { start } from "../../site/page/render.ts";

const INDEX_HTML = readFileSync(
	resolve(process.cwd(), "site/index.html"),
	"utf8",
);

export type FakeSite = {
	index: unknown;
	files: Record<string, unknown>;
	owner?: unknown;
	raw: Record<string, string>;
	statuses: Record<string, number>;
	// Answers wait for these
	holds: Record<string, Promise<void>>;
	requested: string[];
	posts: { path: string; body: unknown }[];
};

type Entry = Record<string, unknown> & { id: string; type: string };
type OpenAlex = {
	topics?: { name: string; field: string }[];
	keywords?: string[];
};

export type SavedState = Partial<
	Record<
		"read" | "tags" | "comments" | "feedback" | "takeaways" | "standouts",
		Record<string, unknown>
	>
>;

export function ownerState(saved: SavedState = {}): SavedState {
	return {
		read: {},
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
		...saved,
	};
}

export function settle(ms = 0): Promise<void> {
	return new Promise((done) => setTimeout(done, ms));
}

export function paperEntry(id: string, title: string, extra = {}): Entry {
	return { id: `arxiv:${id}`, type: "paper", title: title, ...extra };
}
export function newsEntry(id: string, title: string, extra = {}): Entry {
	return { id: `news:${id}`, type: "news", title: title, ...extra };
}

export function siteOf(lines: { date: string; entries: Entry[] }[]): FakeSite {
	const days: IndexDay[] = [];
	const months: Record<string, string> = {};
	const files: Record<string, unknown> = {};
	const sorted = [...lines].sort((a, b) => b.date.localeCompare(a.date));
	for (const line of sorted) {
		const month = line.date.slice(0, 7);
		days.push({
			date: line.date,
			month: month,
			entries: line.entries.map((entry) => ({
				id: entry.id,
				type: entry.type,
			})),
		});
		months[month] = `months/${month}.json`;
		const file = files[`data/months/${month}.json`] as
			| {
					lines: unknown[];
			  }
			| undefined;
		if (file === undefined)
			files[`data/months/${month}.json`] = { lines: [line] };
		else file.lines.push(line);
	}
	files["data/search.json"] = {
		entries: lines.flatMap((line) =>
			line.entries.map((entry) => {
				const openalex = entry.openalex as OpenAlex | undefined;
				const main = openalex?.topics?.[0];
				return {
					id: entry.id,
					date: line.date,
					type: entry.type,
					topic: main ? { name: main.name, field: main.field } : null,
					keywords: openalex?.keywords ?? [],
					venue: typeof entry.venue === "string" ? entry.venue : null,
				};
			}),
		),
	};
	const first = new Set(
		[...new Set(days.map((day) => day.date))].slice(0, FIRST_DAYS),
	);
	files["data/newest.json"] = {
		lines: sorted.filter((line) => first.has(line.date)),
	};
	const index: SiteIndex = { days: days, months: months };
	return {
		index: index,
		files: files,
		raw: {},
		statuses: {},
		holds: {},
		requested: [],
		posts: [],
	};
}

// Every day past today's month file
export function monthFilesOnly(site: FakeSite): FakeSite {
	delete site.files["data/newest.json"];
	return site;
}

// As the Worker answers them
function markedPapersOf(site: FakeSite) {
	const owner = site.owner as {
		standouts?: Record<string, { date: string | null; note: string }>;
	};
	const entries = new Map<string, Entry>();
	for (const [name, file] of Object.entries(site.files)) {
		if (!name.startsWith("data/months/")) continue;
		const lines = (file as { lines: { entries: Entry[] }[] }).lines;
		for (const line of lines)
			for (const entry of line.entries) entries.set(entry.id, entry);
	}
	const papers = [];
	for (const [id, mark] of Object.entries(owner.standouts ?? {})) {
		const entry = entries.get(id);
		if (entry !== undefined && mark.date !== null)
			papers.push({ entry: entry, date: mark.date, note: mark.note });
	}
	return { papers: papers };
}

function serve(site: FakeSite) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
			const clean = path.replace(/^\.\.\//, "");
			if (init?.method === "POST") {
				site.posts.push({ path: clean, body: JSON.parse(init.body ?? "null") });
				await site.holds[clean];
				return new Response("{}", { status: site.statuses[clean] ?? 200 });
			}
			site.requested.push(clean);
			await site.holds[clean];
			const status = site.statuses[clean];
			if (status !== undefined && status !== 200)
				return new Response("", { status: status });
			const raw = site.raw[clean];
			if (raw !== undefined) return new Response(raw, { status: 200 });
			if (clean === "data/index.json") {
				if (site.index === undefined) return new Response("", { status: 404 });
				return Response.json(site.index);
			}
			if (clean === "api/owner/state") {
				if (site.owner === undefined) return new Response("", { status: 403 });
				return Response.json(site.owner);
			}
			if (clean === "api/owner/selected") {
				if (site.owner === undefined) return new Response("", { status: 403 });
				return Response.json(markedPapersOf(site));
			}
			const file = site.files[clean];
			if (file === undefined) return new Response("", { status: 404 });
			return Response.json(file);
		}),
	);
}

// Stubs layout, mouse window
export function stubBrowser(wide = false, phone = false) {
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches:
			(wide && query.includes("min-width")) || (phone && query === PHONE_QUERY),
		media: query,
		addEventListener: () => {},
		removeEventListener: () => {},
	}));
	vi.stubGlobal("visualViewport", null);
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	Element.prototype.scrollIntoView = () => {};
	Object.defineProperty(document, "fonts", {
		value: { ready: Promise.resolve() },
		configurable: true,
	});
	HTMLDialogElement.prototype.showModal = function () {
		// As browsers refuse one
		if (!this.isConnected)
			throw new DOMException("Not in the document", "InvalidStateError");
		this.setAttribute("open", "");
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute("open");
		this.dispatchEvent(new Event("close"));
	};
}

export function loadKatex() {
	for (const file of ["katex.min.js", "auto-render.min.js"]) {
		const code = readFileSync(
			resolve(process.cwd(), "site/katex", file),
			"utf8",
		);
		new Function(code).call(globalThis);
	}
}

export function unloadKatex() {
	Reflect.deleteProperty(globalThis, "katex");
	Reflect.deleteProperty(globalThis, "renderMathInElement");
}

const pageListeners: [
	EventTarget,
	string,
	EventListenerOrEventListenerObject,
	boolean | AddEventListenerOptions | undefined,
][] = [];

const realAdd = new Map<EventTarget, EventTarget["addEventListener"]>();

export function releasePage() {
	for (const [target, type, listener, options] of pageListeners.splice(0))
		target.removeEventListener(type, listener, options);
}

function recordListeners() {
	for (const target of [document, window]) {
		let add = realAdd.get(target);
		if (add === undefined) {
			add = target.addEventListener;
			realAdd.set(target, add);
		}
		const original = add;
		vi.spyOn(target, "addEventListener").mockImplementation(
			(type, listener, options) => {
				if (listener !== null)
					pageListeners.push([target, type, listener, options]);
				original.call(target, type, listener, options);
			},
		);
	}
}

// Default: Sunday noon in Jakarta
export function usePage(now: string | null = "2026-09-27T05:00:00Z"): void {
	beforeEach(() => {
		if (now === null) return;
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(now));
	});
	afterEach(() => {
		releasePage();
		sessionStorage.clear();
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		unloadKatex();
		history.replaceState(null, "", "/");
		document.body.replaceChildren();
	});
}

// firstPaint: return before the newest month's later days are drawn
export async function openPage(
	site: FakeSite,
	options: {
		owner?: boolean;
		hash?: string;
		narrow?: boolean;
		firstPaint?: boolean;
		phone?: boolean;
	} = {},
) {
	const body = INDEX_HTML.slice(
		INDEX_HTML.indexOf("<body>") + 6,
		INDEX_HTML.indexOf("<script"),
	);
	document.body.innerHTML = body;
	const path = options.owner ? "/liminal-space/owner/" : "/liminal-space/";
	history.replaceState(null, "", `${path}${options.hash ?? ""}`);
	stubBrowser(
		options.narrow !== true && options.phone !== true,
		options.phone === true,
	);
	serve(site);
	recordListeners();
	const drawn = await start();
	if (options.firstPaint !== true) await drawn.allDrawn;
}

export function texts(selector: string) {
	return [...document.querySelectorAll(selector)].map((node) =>
		(node.textContent ?? "").trim(),
	);
}

export function shownTitles() {
	return [...document.querySelectorAll<HTMLElement>("main article")]
		.filter(
			(one) => !one.hidden && !one.closest("[hidden], details:not([open])"),
		)
		.map((one) => one.querySelector(".entry__title")?.textContent);
}

export function listedTitles() {
	return [...document.querySelectorAll<HTMLElement>(".contents li:not([role])")]
		.filter((one) => !one.closest("[hidden]"))
		.map((one) => one.textContent);
}

export function pickInSearch(blankName: string, label: string) {
	const blank = document.querySelector<HTMLElement>(
		`[data-blank="${blankName}"]`,
	);
	if (blank === null) throw new Error(`no blank ${blankName}`);
	if (blank.getAttribute("aria-expanded") !== "true") blank.click();
	const word = [
		...document.querySelectorAll<HTMLButtonElement>(
			"#search-choices .search__word",
		),
	].find((one) => one.getAttribute("aria-label") === label);
	if (word === undefined) throw new Error(`no choice ${label}`);
	word.click();
}

// Frames run only when asked
export function holdFrames() {
	const waiting: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		waiting.push(callback);
		return waiting.length;
	});
	return async function frame() {
		for (const callback of waiting.splice(0)) callback(performance.now());
		for (let tick = 0; tick < 5; tick++) await settle();
	};
}
