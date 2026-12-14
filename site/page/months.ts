import type { IndexDay } from "../../shared/site-data-shape.ts";
import { checkDigests } from "./check.ts";
import { contentsTitles } from "./contents.ts";
import type { MonthLoader } from "./data.ts";
import { dayLabel, itemCount, mergeDays, shortDayLabel } from "./days.ts";
import { el, status } from "./dom.ts";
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

export type Months = {
	drawDays: (main: HTMLElement, days: Day[], laterDays: IndexDay[]) => void;
	fillMonth: (month: string, monthLines: unknown[], asked?: OlderDay) => void;
	drawLater: (days: Day[]) => Promise<void>;
	showDayError: (pair: OlderDay) => void;
	openOlderDay: (pair: OlderDay) => void;
	loadMonths: (months: string[], wanted: ReadonlySet<string>) => Promise<void>;
};

// Days drawn before the first paint
export const FIRST_DAYS = 3;

function afterPaint() {
	return new Promise<void>((done) =>
		requestAnimationFrame(() => setTimeout(done, 0)),
	);
}

export function createMonths(model: PageModel, deps: MonthsDeps): Months {
	const newestMonth = model.newest.date.slice(0, 7);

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
				console.error(`${pair.day.date} not drawn:`, error);
				showDayError(pair);
			}
		}
	}

	// The newest month fills only the day asked for
	function fillMonth(month: string, monthLines: unknown[], asked?: OlderDay) {
		let waiting = waitingDays(month);
		if (month === newestMonth)
			waiting = waiting.filter((pair) => pair === asked);
		if (waiting.length === 0) return;
		const checkedMonth = checkDigests(monthLines);
		fillDays(waiting, mergeDays(checkedMonth.lines));
		// Newest month's skips already shown
		if (month !== newestMonth && checkedMonth.skipped.length > 0) {
			for (const item of checkedMonth.skipped) model.skipped.push(item);
			const updated = skippedWarning(model.skipped);
			if (model.warning) model.warning.replaceWith(updated);
			else model.header.append(updated);
			model.warning = updated;
		}
		deps.collectContents();
		deps.redraw();
		deps.refilter();
	}

	async function drawLater(days: Day[]) {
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
		if (pair.ids === null || pair.error !== null) return;
		const error = status("danger", "Couldn't load this day");
		error.classList.add("day__error");
		const summary = pair.details.querySelector("summary");
		if (summary) summary.after(error);
		pair.error = error;
	}

	function openOlderDay(pair: OlderDay) {
		if (pair.ids === null) return;
		if (pair.error !== null) {
			pair.error.remove();
			pair.error = null;
		}
		deps
			.loadMonth(pair.month)
			.then((monthLines) => fillMonth(pair.month, monthLines, pair))
			.catch((error) => {
				console.error(`${pair.day.date} not loaded:`, error);
				showDayError(pair);
			});
	}

	function loadMonths(months: string[], _wanted: ReadonlySet<string>) {
		const waiting = new Set<string>();
		for (const pair of model.olderPairs) {
			// The newest month draws itself
			if (pair.month === newestMonth) continue;
			if (pair.ids !== null && months.includes(pair.month))
				waiting.add(pair.month);
		}
		const loads = Array.from(waiting).map((month) =>
			deps
				.loadMonth(month)
				.then(
					(monthLines) => fillMonth(month, monthLines),
					() => undefined,
				)
				.catch((error) => console.error(`${month} not drawn:`, error)),
		);
		return Promise.all(loads).then(() => undefined);
	}

	return {
		drawDays: drawDays,
		fillMonth: fillMonth,
		drawLater: drawLater,
		showDayError: showDayError,
		openOlderDay: openOlderDay,
		loadMonths: loadMonths,
	};
}
