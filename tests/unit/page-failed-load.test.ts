// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	type FakeSite,
	openPage,
	paperEntry,
	releasePage,
	siteOf,
	texts,
} from "../support/page-site.ts";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Sunday noon in Jakarta
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
});

afterEach(() => {
	releasePage();
	sessionStorage.clear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	history.replaceState(null, "", "/");
	document.body.replaceChildren();
});

const TODAY = "2026-09-27";
const STATE = "api/owner/state";
const LOGS = "api/owner/logs";
const FIRST = "arxiv:2609.00001";
const settle = () => new Promise((done) => setTimeout(done, 0));

function ownerSite(): FakeSite {
	const site = siteOf([
		{ date: TODAY, entries: [paperEntry("2609.00001", "P1")] },
		{ date: "2026-09-26", entries: [paperEntry("2609.00002", "P2")] },
	]);
	site.owner = {
		read: { [FIRST]: { depth: "abstract", date: TODAY } },
		tags: {},
		comments: {},
		feedback: {},
		takeaways: {},
		standouts: { [FIRST]: { date: TODAY, note: "Worth it" } },
	};
	return site;
}

// Four older days, one unrendered
function longSite(): FakeSite {
	return siteOf(
		[27, 26, 25, 24].map((day) => ({
			date: `2026-09-${day}`,
			entries: [paperEntry(`2609.000${day}`, `P${day}`)],
		})),
	);
}

const found = <T extends Element>(selector: string): T => {
	const node = document.querySelector<T>(selector);
	if (node === null) throw new Error(`no ${selector}`);
	return node;
};
const tryAgain = () => {
	const button = [...document.querySelectorAll("#freshness button")].find(
		(one) => one.textContent === "Try again",
	);
	if (!(button instanceof HTMLButtonElement)) throw new Error("no Try again");
	return button;
};
const abstractButton = () =>
	found<HTMLButtonElement>(`[id="${FIRST}"] button[aria-label="Abstract"]`);
const spoken = () => texts("[role=status]").join(" ");

async function go(hash: string) {
	location.hash = hash;
	window.dispatchEvent(new HashChangeEvent("hashchange"));
	await settle();
}

test("an owner's page without its state is read-only and saves nothing", async () => {
	const site = ownerSite();
	site.statuses[STATE] = 500;
	await openPage(site, { owner: true });
	expect(found("#page").classList.contains("page--stateless")).toBe(true);
	expect(document.querySelector(".progress")?.textContent).toBe("");
	abstractButton().click();
	await settle();
	expect(site.posts).toEqual([]);
});

test("Try again reads the state into the page that is already drawn", async () => {
	const site = ownerSite();
	site.statuses[STATE] = 500;
	await openPage(site, { owner: true });
	const article = found(`[id="${FIRST}"]`);
	const folded = found<HTMLDetailsElement>("details.day");
	folded.open = true;
	delete site.statuses[STATE];
	tryAgain().click();
	await vi.waitFor(() =>
		expect(abstractButton().getAttribute("aria-pressed")).toBe("true"),
	);
	expect(found(`[id="${FIRST}"]`)).toBe(article);
	expect(folded.open).toBe(true);
	expect(found("#page").classList.contains("page--stateless")).toBe(false);
	expect(texts("#freshness .status")).not.toContain(
		"Couldn't load your reading state",
	);
	expect(document.querySelector(".progress")?.textContent).not.toBe("");
	abstractButton().click();
	await settle();
	expect(site.posts.map((one) => one.path)).toEqual(["api/owner/read"]);
});

test("returning to the page asks for the state again", async () => {
	const site = ownerSite();
	site.statuses[STATE] = 500;
	await openPage(site, { owner: true });
	delete site.statuses[STATE];
	document.dispatchEvent(new Event("visibilitychange"));
	await vi.waitFor(() =>
		expect(abstractButton().getAttribute("aria-pressed")).toBe("true"),
	);
});

test("Selected takes notes once the state arrives", async () => {
	const site = ownerSite();
	site.statuses[STATE] = 500;
	await openPage(site, { owner: true, hash: "#selected" });
	await vi.waitFor(() =>
		expect(texts("#selected-view .standout__text")).toEqual(["Worth it"]),
	);
	expect(document.querySelector("#selected-view textarea")).toBeNull();
	delete site.statuses[STATE];
	tryAgain().click();
	await vi.waitFor(() =>
		expect(found<HTMLTextAreaElement>("#selected-view textarea").value).toBe(
			"Worth it",
		),
	);
});

test("Refresh reloads after the first load failed", async () => {
	const site = ownerSite();
	site.statuses["data/index.json"] = 500;
	vi.spyOn(console, "error").mockImplementation(() => {});
	await openPage(site, { owner: true, phone: true });
	// jsdom can't reload
	const reload = vi.fn();
	vi.stubGlobal("location", { reload: reload });
	found<HTMLButtonElement>(".phone-bar__refresh").click();
	expect(reload).toHaveBeenCalledOnce();
});

test.each([
	["Try again", () => tryAgain().click()],
	[
		"a return to the page",
		() => document.dispatchEvent(new Event("visibilitychange")),
	],
])(
	"comments a link asks for open once the state is read on %s",
	async (_name, readState) => {
		const site = ownerSite();
		(site.owner as { comments: unknown }).comments = {
			[FIRST]: [
				{
					id: "t1",
					field: null,
					passage: null,
					occurrence: null,
					comments: [
						{
							id: "c1",
							text: "Does it hold?",
							created: "2026-09-27T04:00:00.000Z",
							edited: null,
						},
					],
				},
			],
		};
		site.statuses[STATE] = 500;
		const panel = () => document.querySelector("dialog[open]");
		await openPage(site, {
			owner: true,
			narrow: true,
			hash: `?comments=open#${FIRST}`,
		});
		expect(panel()).toBeNull();
		delete site.statuses[STATE];
		readState();
		await vi.waitFor(() =>
			expect(panel()?.textContent).toContain("Does it hold?"),
		);
		document.querySelector<HTMLDialogElement>("dialog[open]")?.close();
		document.dispatchEvent(new Event("visibilitychange"));
		await settle();
		expect(panel()).toBeNull();
	},
);

test("Selected and Logs show when the digests can't be loaded", async () => {
	const site = ownerSite();
	site.statuses["data/index.json"] = 500;
	site.files[LOGS] = { logs: [] };
	vi.spyOn(console, "error").mockImplementation(() => {});
	await openPage(site, { owner: true });
	await go("#selected");
	await vi.waitFor(() =>
		expect(found<HTMLTextAreaElement>("#selected-view textarea").value).toBe(
			"Worth it",
		),
	);
	await go("#logs");
	await vi.waitFor(() =>
		expect(texts("#logs-view .scout-logs__none")).toHaveLength(1),
	);
});

test("the failed digests have a Try again that reloads", async () => {
	const site = ownerSite();
	site.statuses["data/index.json"] = 500;
	vi.spyOn(console, "error").mockImplementation(() => {});
	await openPage(site, { owner: true });
	// jsdom can't reload
	const reload = vi.fn();
	vi.stubGlobal("location", { reload: reload });
	const button = found<HTMLButtonElement>("#digests button");
	expect(button.textContent).toBe("Try again");
	button.click();
	expect(reload).toHaveBeenCalledOnce();
});

test("Logs asks again on the next visit after a failure", async () => {
	const site = ownerSite();
	site.statuses[LOGS] = 500;
	await openPage(site, { owner: true, hash: "#logs" });
	await vi.waitFor(() =>
		expect(texts("#logs-view .status")).toEqual([
			"Couldn't load the scout logs",
		]),
	);
	delete site.statuses[LOGS];
	site.files[LOGS] = { logs: [] };
	await go("#papers");
	await go("#logs");
	await vi.waitFor(() =>
		expect(texts("#logs-view .scout-logs__none")).toHaveLength(1),
	);
	await go("#papers");
	await go("#logs");
	expect(site.requested.filter((path) => path === LOGS)).toHaveLength(2);
});

test("an unfolded day says it is loading until its month arrives", async () => {
	const site = longSite();
	delete site.files["data/newest.json"];
	let release = () => {};
	const month = "data/months/2026-09.json";
	await openPage(site, { owner: false, firstPaint: true });
	await settle();
	site.holds[month] = new Promise((done) => {
		release = done;
	});
	releasePage();
	document.body.replaceChildren();
	site.files["data/newest.json"] = {
		lines: [27, 26, 25].map((day) => ({
			date: `2026-09-${day}`,
			entries: [paperEntry(`2609.000${day}`, `P${day}`)],
		})),
	};
	await openPage(site, { firstPaint: true });
	const day = found<HTMLDetailsElement>('details[data-date="2026-09-24"]');
	day.open = true;
	day.dispatchEvent(new Event("toggle"));
	expect(day.querySelector("summary + .day__loading")?.textContent).toBe(
		"Loading this day…",
	);
	release();
	await vi.waitFor(() => expect(day.querySelector("article")).not.toBeNull());
	expect(day.querySelector(".day__loading")).toBeNull();
});

test.each([
	["data/index.json", "Couldn't load digests"],
	[STATE, "Couldn't load your reading state"],
	[LOGS, "Couldn't load the scout logs"],
	["api/owner/selected", "Couldn't load the selected papers"],
])("a failed %s is announced", async (path, said) => {
	const site = ownerSite();
	site.statuses[path] = 500;
	vi.spyOn(console, "error").mockImplementation(() => {});
	const hash = path === LOGS ? "#logs" : "#selected";
	await openPage(site, { owner: true, hash: hash });
	await vi.waitFor(() => expect(spoken()).toContain(said));
});

test("a day that fails to load is announced", async () => {
	const site = longSite();
	site.statuses["data/months/2026-09.json"] = 500;
	vi.spyOn(console, "error").mockImplementation(() => {});
	await openPage(site);
	const day = found<HTMLDetailsElement>('details[data-date="2026-09-24"]');
	await vi.waitFor(() => expect(spoken()).toContain("Couldn't load this day"));
	// Unfolding asks again
	day.open = true;
	day.dispatchEvent(new Event("toggle"));
	expect(day.querySelector(".day__error")).toBeNull();
	await vi.waitFor(() =>
		expect(day.querySelector(".day__error")).not.toBeNull(),
	);
	expect(day.querySelector(".day__loading")).toBeNull();
});
