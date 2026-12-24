// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { holdNewDay, loadNewDayOnReturn } from "../../site/page/new-day.ts";

const SHOWN = "2026-09-27";
const NEXT = "2026-09-28";
const MINUTE = 60_000;
const MONTHS = { "2026-09": "months/2026-09.json" };

let published = SHOWN;
let status = 200;
const fetched = vi.fn(async (_path: string) =>
	Response.json(
		{
			days: [{ date: published, month: "2026-09", entries: [] }],
			months: MONTHS,
		},
		{ status: status },
	),
);
const listeners: EventListenerOrEventListenerObject[] = [];

beforeEach(() => {
	published = SHOWN;
	status = 200;
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-09-27T05:00:00Z"));
	vi.stubGlobal("fetch", fetched);
	history.replaceState(null, "", "/liminal-space/owner/");
	const add = document.addEventListener.bind(document);
	vi.spyOn(document, "addEventListener").mockImplementation(
		(type, listener, options) => {
			listeners.push(listener);
			add(type, listener, options);
		},
	);
});

afterEach(() => {
	for (const listener of listeners.splice(0))
		document.removeEventListener("visibilitychange", listener);
	Reflect.deleteProperty(document, "visibilityState");
	fetched.mockClear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const settle = () => new Promise((done) => setTimeout(done, 10));

function turn(state: "hidden" | "visible") {
	Object.defineProperty(document, "visibilityState", {
		value: state,
		configurable: true,
	});
	document.dispatchEvent(new Event("visibilitychange"));
}

async function returnAfter(minutes: number) {
	turn("hidden");
	vi.setSystemTime(Date.now() + minutes * MINUTE);
	turn("visible");
	await settle();
}

function watch(isBusy: () => boolean = () => false) {
	const load = vi.fn();
	loadNewDayOnReturn(SHOWN, isBusy, load);
	return load;
}

test("returning to the page after a newer day was published loads it", async () => {
	const load = watch();
	published = NEXT;
	await returnAfter(5);
	expect(load).toHaveBeenCalledOnce();
	expect(fetched).toHaveBeenCalledWith("../data/index.json");
});

test("the same newest day loads nothing", async () => {
	const load = watch();
	await returnAfter(60);
	expect(fetched).toHaveBeenCalledOnce();
	expect(load).not.toHaveBeenCalled();
});

test("the page looks at most once in 5 minutes, loading it included", async () => {
	watch();
	await returnAfter(4);
	expect(fetched).not.toHaveBeenCalled();
	await returnAfter(1);
	expect(fetched).toHaveBeenCalledTimes(1);
	await returnAfter(4);
	expect(fetched).toHaveBeenCalledTimes(1);
	await returnAfter(1);
	expect(fetched).toHaveBeenCalledTimes(2);
});

test("nothing is looked up while the page is hidden or only left open", async () => {
	watch();
	vi.setSystemTime(Date.now() + 60 * MINUTE);
	turn("hidden");
	await settle();
	expect(fetched).not.toHaveBeenCalled();
});

test("while something is open or unsaved nothing loads, and the next return tries again", async () => {
	let busy = true;
	const load = watch(() => busy);
	published = NEXT;
	await returnAfter(5);
	expect(fetched).not.toHaveBeenCalled();
	busy = false;
	await returnAfter(0);
	expect(load).toHaveBeenCalledOnce();
});

test("something opened while the page looks holds the load until the next return", async () => {
	let busy = false;
	const load = watch(() => busy);
	published = NEXT;
	fetched.mockImplementationOnce(async () => {
		busy = true;
		return Response.json({
			days: [{ date: NEXT, month: "2026-09", entries: [] }],
			months: MONTHS,
		});
	});
	await returnAfter(5);
	expect(load).not.toHaveBeenCalled();
	busy = false;
	await returnAfter(0);
	expect(load).toHaveBeenCalledOnce();
});

test("a tapped reply holds the new day until the page is left again", async () => {
	const load = watch();
	published = NEXT;
	turn("hidden");
	vi.setSystemTime(Date.now() + 5 * MINUTE);
	holdNewDay();
	turn("visible");
	await settle();
	expect(load).not.toHaveBeenCalled();
	await returnAfter(0);
	expect(load).toHaveBeenCalledOnce();
});

test("a look the site doesn't answer loads nothing", async () => {
	const load = watch();
	published = NEXT;
	status = 500;
	await returnAfter(5);
	expect(load).not.toHaveBeenCalled();
});
