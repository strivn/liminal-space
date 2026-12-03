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
};

export type Months = {
	drawDays: (
		main: HTMLElement,
		days: Day[],
		olderMonthDays: IndexDay[],
	) => void;
	fillMonth: (month: string, monthLines: unknown[]) => void;
	showDayError: (pair: OlderDay) => void;
	openOlderDay: (pair: OlderDay) => void;
	loadMonths: (months: string[]) => Promise<void>;
};

export function createMonths(model: PageModel, deps: MonthsDeps): Months {
	function drawDays(
		main: HTMLElement,
		days: Day[],
		olderMonthDays: IndexDay[],
	) {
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
		for (const indexDay of olderMonthDays) {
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
				if (details.open) openOlderDay(pair);
			});
		}
	}

	function fillDay(pair: OlderDay, loaded: Day | undefined) {
		let entries: Entry[] = [];
		if (loaded !== undefined) entries = loaded.entries;
		const day: Day = { date: pair.day.date, entries: entries };
		const nodes = deps.dayEntries(day, "now");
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
		deps.drawComments(pair.details);
	}

	function fillMonth(month: string, monthLines: unknown[]) {
		const waiting = model.olderPairs.filter(
			(pair) => pair.month === month && pair.ids !== null,
		);
		if (waiting.length === 0) return;
		const checkedMonth = checkDigests(monthLines);
		const byDate = new Map<string, Day>();
		for (const day of mergeDays(checkedMonth.lines)) byDate.set(day.date, day);
		for (const pair of waiting) {
			try {
				fillDay(pair, byDate.get(pair.day.date));
			} catch (error) {
				console.error(`${pair.day.date} not drawn:`, error);
				showDayError(pair);
			}
		}
		if (checkedMonth.skipped.length > 0) {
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
			.then((monthLines) => fillMonth(pair.month, monthLines))
			.catch((error) => {
				console.error(`${pair.day.date} not loaded:`, error);
				showDayError(pair);
			});
	}

	function loadMonths(months: string[]) {
		const waiting = new Set<string>();
		for (const pair of model.olderPairs) {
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
		showDayError: showDayError,
		openOlderDay: openOlderDay,
		loadMonths: loadMonths,
	};
}
