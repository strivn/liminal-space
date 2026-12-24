import type { IndexDay } from "../../shared/site-data-shape.ts";
import { checkDigests } from "./check.ts";
import { contentsTitles } from "./contents.ts";
import type { MonthLoader } from "./data.ts";
import { dayLabel, itemCount, mergeDays, shortDayLabel } from "./days.ts";
import { announce, el, NOTICE_MS, status } from "./dom.ts";
import { type Typesetting, typesetFolded } from "./entry.ts";
import type { OlderDay } from "./older-day.ts";
import type { PageModel } from "./page-model.ts";
import type { Day, Entry, Skipped } from "./types.ts";

export function skippedWarning(skipped: Skipped[]) {
	const list = el("ul");
	let count = 0;
	for (const item of skipped) {
		count += item.count;
		list.append(el("li", null, `${item.id}: ${item.reason}`));
		console.warn(`Not shown: ${item.id}: ${item.reason}`);
	}
	let text = `${count} entries couldn't be shown`;
	if (count === 1) text = "1 entry couldn't be shown";
	const arrow = el("span", { class: "skipped__arrow", "aria-hidden": "true" });
	return el(
		"details",
		{ class: "skipped" },
		el("summary", null, arrow, status("warning", text)),
		list,
	);
}

function dayRow(date: string, count: number) {
	return el(
		"summary",
		null,
		el("h2", { class: "day__date" }, dayLabel(date)),
		` · ${itemCount(count)}`,
	);
}

export type MonthsDeps = {
	loadMonth: MonthLoader;
	dayEntries: (day: Day, typesetting: Typesetting) => HTMLElement[];
	drawComments: (details: HTMLElement) => void;
	collectContents: () => void;
	redraw: () => void;
	refilter: () => void;
	filterDay: (pair: OlderDay) => void;
};

type Months = {
	drawDays: (main: HTMLElement, days: Day[], laterDays: IndexDay[]) => void;
	fillMonth: (month: string, monthLines: unknown[], asked?: OlderDay) => void;
	drawLater: () => Promise<void>;
	showDayError: (pair: OlderDay) => void;
	openOlderDay: (pair: OlderDay) => void;
	bringFirst: (pair: OlderDay) => void;
	loadMonths: (months: string[], wanted: ReadonlySet<string>) => Promise<void>;
};

function afterPaint() {
	return new Promise<void>((done) =>
		requestAnimationFrame(() => setTimeout(done, 0)),
	);
}

export function createMonths(model: PageModel, deps: MonthsDeps): Months {
	const newestMonth = model.newest.date.slice(0, 7);
	// Drawn one per frame
	const queue: OlderDay[] = [];
	// Days the owner opened
	const opened = new Set<OlderDay>();
	const loaded = new Map<string, Day[]>();
	const loading = new Set<string>();
	let draining = false;
	// Then others may fill it
	let restFailed = false;
	let search: { pairs: Set<OlderDay>; done: () => void } | null = null;

	function drawDays(main: HTMLElement, days: Day[], laterDays: IndexDay[]) {
		model.newestSection.append(...deps.dayEntries(model.newest, "now"));
		main.append(model.newestSection);
		for (const day of days.slice(1)) {
			const details = el(
				"details",
				{ class: "day", "data-date": day.date },
				dayRow(day.date, day.entries.length),
				...deps.dayEntries(day, "on unfold"),
			);
			details.addEventListener("toggle", () => {
				if (!details.open) return;
				typesetFolded(details);
				deps.drawComments(details);
			});
			main.append(details);
			model.olderPairs.push({
				day: day,
				details: details,
				month: day.date.slice(0, 7),
				ids: null,
				indexEntries: [],
				error: null,
			});
		}
		for (const indexDay of laterDays) {
			const ids = indexDay.entries.map((entry) => entry.id);
			const details = el(
				"details",
				{ class: "day", "data-date": indexDay.date },
				dayRow(indexDay.date, ids.length),
			);
			main.append(details);
			const pair: OlderDay = {
				day: { date: indexDay.date, entries: [] },
				details: details,
				month: indexDay.month,
				ids: ids,
				indexEntries: indexDay.entries,
				error: null,
			};
			model.olderPairs.push(pair);
			details.addEventListener("toggle", () => {
				if (!details.open) return;
				if (pair.ids !== null) openOlderDay(pair);
				else if (pair.month === newestMonth) unfolded(details);
			});
		}
	}

	function unfolded(details: HTMLDetailsElement) {
		typesetFolded(details);
		deps.drawComments(details);
	}

	function fillDay(pair: OlderDay, loaded: Day | undefined) {
		let entries: Entry[] = [];
		if (loaded !== undefined) entries = loaded.entries;
		const day: Day = { date: pair.day.date, entries: entries };
		// Folded days typeset on unfold
		const folded = pair.month === newestMonth && !pair.details.open;
		const nodes = deps.dayEntries(day, folded ? "on unfold" : "now");
		pair.ids = null;
		clearLoading(pair);
		if (pair.error !== null) {
			pair.error.remove();
			pair.error = null;
		}
		pair.day = day;
		if (entries.length === 0) {
			pair.details.remove();
			if (pair.row) pair.row.remove();
			if (pair.titles) pair.titles.remove();
			return;
		}
		const summary = pair.details.querySelector("summary");
		if (summary) summary.replaceWith(dayRow(pair.day.date, entries.length));
		if (pair.row) {
			pair.row.textContent = `${shortDayLabel(pair.day.date)} · ${itemCount(entries.length)}`;
		}
		if (pair.titles) pair.titles.replaceChildren(...contentsTitles(entries));
		pair.details.append(...nodes);
		if (!folded) deps.drawComments(pair.details);
	}

	function clearLoading(pair: OlderDay) {
		pair.details.querySelector(".day__loading")?.remove();
	}

	function waitingDays(month: string) {
		return model.olderPairs.filter(
			(pair) => pair.month === month && pair.ids !== null,
		);
	}

	function fillDays(pairs: OlderDay[], days: Day[]) {
		const byDate = new Map<string, Day>();
		for (const day of days) byDate.set(day.date, day);
		for (const pair of pairs) {
			// Skip days already filled
			if (pair.ids === null) continue;
			try {
				fillDay(pair, byDate.get(pair.day.date));
			} catch (error) {
				dayFailed(pair, error);
			}
		}
	}

	// A month's days, checked once
	function daysOf(month: string, monthLines: unknown[]): Day[] {
		const known = loaded.get(month);
		if (known !== undefined) return known;
		const checkedMonth = checkDigests(monthLines);
		const days = mergeDays(checkedMonth.lines);
		loaded.set(month, days);
		// Some were shown already
		const shown = new Set(model.skipped.map((s) => `${s.id} ${s.reason}`));
		const added = checkedMonth.skipped.filter(
			(s) => !shown.has(`${s.id} ${s.reason}`),
		);
		if (added.length > 0) {
			for (const item of added) model.skipped.push(item);
			const updated = skippedWarning(model.skipped);
			if (model.warning) model.warning.replaceWith(updated);
			else model.header.append(updated);
			model.warning = updated;
		}
		return days;
	}

	// Asked fills only that day
	function fillMonth(month: string, monthLines: unknown[], asked?: OlderDay) {
		let waiting = waitingDays(month);
		if ((month === newestMonth && !restFailed) || asked !== undefined)
			waiting = waiting.filter((pair) => pair === asked);
		if (waiting.length === 0) return;
		fillDays(waiting, daysOf(month, monthLines));
		deps.collectContents();
		deps.redraw();
		deps.refilter();
	}

	function enqueue(pair: OlderDay) {
		if (!queue.includes(pair)) queue.push(pair);
		if (loaded.has(pair.month) || loading.has(pair.month)) return;
		loading.add(pair.month);
		deps.loadMonth(pair.month).then(
			(monthLines) => {
				loading.delete(pair.month);
				try {
					daysOf(pair.month, monthLines);
				} catch (error) {
					monthFailed(pair.month, error);
					return;
				}
				drain();
			},
			(error) => {
				loading.delete(pair.month);
				monthFailed(pair.month, error);
			},
		);
	}

	function monthFailed(month: string, error: unknown) {
		console.error(`${month} not loaded:`, error);
		for (const pair of queue.filter((queued) => queued.month === month)) {
			queue.splice(queue.indexOf(pair), 1);
			opened.delete(pair);
			showDayError(pair);
		}
		settle();
	}

	// Resolves the search once drawn
	function settle() {
		if (search === null) return;
		const pairs = search.pairs;
		if (queue.some((pair) => pairs.has(pair))) return;
		search.done();
		search = null;
	}

	function drain() {
		if (draining) return;
		draining = true;
		drawQueue().catch((error) => console.error("Older days not drawn:", error));
	}

	const drawable = () => queue.find((pair) => loaded.has(pair.month));

	function drawDay(pair: OlderDay) {
		fillDays([pair], loaded.get(pair.month) ?? []);
		// Still waiting means drawing failed
		if (pair.ids !== null) return;
		try {
			deps.filterDay(pair);
		} catch (error) {
			dayFailed(pair, error);
		}
	}

	function logged(what: string, step: () => void) {
		try {
			step();
		} catch (error) {
			console.error(`${what} failed:`, error);
		}
	}

	async function drawQueue() {
		let drawn = 0;
		try {
			while (drawable() !== undefined) {
				// biome-ignore lint/performance/noAwaitInLoops: one day per frame
				await afterPaint();
				const pair = drawable();
				if (pair === undefined) break;
				queue.splice(queue.indexOf(pair), 1);
				opened.delete(pair);
				if (pair.ids === null) continue;
				drawDay(pair);
				drawn += 1;
			}
			if (drawn > 0) {
				logged("Collecting contents", () => deps.collectContents());
				logged("Redrawing", () => deps.redraw());
			}
		} finally {
			draining = false;
			settle();
		}
	}

	async function drawLater() {
		if (waitingDays(newestMonth).length === 0) return;
		let days: Day[];
		try {
			days = daysOf(newestMonth, await deps.loadMonth(newestMonth));
		} catch (error) {
			console.error(`${newestMonth} not loaded:`, error);
			restFailed = true;
			for (const pair of waitingDays(newestMonth)) markError(pair);
			return;
		}
		let drawn = 0;
		for (const pair of waitingDays(newestMonth)) {
			// Opened or followed meanwhile
			if (pair.ids === null) continue;
			// biome-ignore lint/performance/noAwaitInLoops: one day per frame
			await afterPaint();
			fillDays([pair], days);
			deps.collectContents();
			deps.filterDay(pair);
			drawn += 1;
		}
		if (drawn > 0) deps.redraw();
	}

	function showDayError(pair: OlderDay) {
		if (pair.ids === null) return;
		markError(pair);
	}

	// Also marks drawn days
	function markError(pair: OlderDay) {
		clearLoading(pair);
		if (pair.error !== null) return;
		announce("Couldn't load this day", "quiet", NOTICE_MS);
		const error = status("danger", "Couldn't load this day");
		error.classList.add("day__error");
		const summary = pair.details.querySelector("summary");
		if (summary) summary.after(error);
		pair.error = error;
	}

	function dayFailed(pair: OlderDay, error: unknown) {
		console.error(`${pair.day.date} not drawn:`, error);
		markError(pair);
	}

	function openOlderDay(pair: OlderDay) {
		if (pair.ids === null) return;
		if (pair.error !== null) {
			pair.error.remove();
			pair.error = null;
		}
		// Shows while the month arrives
		if (pair.details.querySelector(".day__loading") === null)
			pair.details
				.querySelector("summary")
				?.after(
					el("p", { class: "empty loading day__loading" }, "Loading this day…"),
				);
		// Unqueued day goes first
		if (!queue.includes(pair)) {
			queue.unshift(pair);
			opened.add(pair);
		}
		enqueue(pair);
		drain();
	}

	// Owner's tapped day goes next
	function bringFirst(pair: OlderDay) {
		if (pair.ids === null) return;
		const at = queue.indexOf(pair);
		if (at !== -1) queue.splice(at, 1);
		openOlderDay(pair);
	}

	function loadMonths(months: string[], wanted: ReadonlySet<string>) {
		const pairs = new Set<OlderDay>();
		for (const pair of model.olderPairs) {
			// The newest month draws itself
			if (pair.month === newestMonth || pair.ids === null) continue;
			if (!months.includes(pair.month)) continue;
			if (pair.ids.some((id) => wanted.has(id))) pairs.add(pair);
		}
		// Drop days no longer wanted
		for (const pair of [...queue]) {
			if (!pairs.has(pair) && !opened.has(pair))
				queue.splice(queue.indexOf(pair), 1);
		}
		search?.done();
		search = null;
		for (const pair of pairs) enqueue(pair);
		return new Promise<void>((done) => {
			search = { pairs: pairs, done: done };
			settle();
			drain();
		});
	}

	return {
		drawDays: drawDays,
		fillMonth: fillMonth,
		drawLater: drawLater,
		showDayError: showDayError,
		openOlderDay: openOlderDay,
		bringFirst: bringFirst,
		loadMonths: loadMonths,
	};
}
