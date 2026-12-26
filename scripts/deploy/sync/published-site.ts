import { isJsonObject } from "../../../shared/narrow.ts";
import type { MonthLine } from "../../../shared/site-data-shape.ts";
import {
	mapInBatches,
	parseAnswer,
	requestWithRetry,
	SyncFailure,
	siteBase,
} from "../site-requests.ts";

const MONTH_FILE_NAME = /^months\/[0-9A-Za-z._-]+\.json$/;

function monthFileLines(answer: unknown): MonthLine[] | null {
	if (!isJsonObject(answer) || !Array.isArray(answer.lines)) {
		return null;
	}
	const lines: MonthLine[] = [];
	for (const line of answer.lines) {
		if (
			!isJsonObject(line) ||
			typeof line.date !== "string" ||
			!Array.isArray(line.entries)
		) {
			return null;
		}
		lines.push({ date: line.date, entries: line.entries });
	}
	return lines;
}

export async function hostedLines(): Promise<MonthLine[]> {
	const base = siteBase();
	const get = { method: "GET", headers: {}, body: null };
	const unreadable = "pull failed: the site's data can't be read";
	const index = parseAnswer(
		await requestWithRetry(`${base}/data/index.json`, get, "pull", "the site"),
	);
	if (!isJsonObject(index) || !isJsonObject(index.months)) {
		throw new SyncFailure(unreadable);
	}
	const months = index.months;
	const names: string[] = [];
	for (const month of Object.keys(months).sort()) {
		const name = months[month];
		if (typeof name !== "string" || !MONTH_FILE_NAME.test(name)) {
			throw new SyncFailure(unreadable);
		}
		names.push(name);
	}
	const byMonth = await mapInBatches(names, async (name) => {
		const text = await requestWithRetry(
			`${base}/data/${name}`,
			get,
			"pull",
			"the site",
		);
		const monthLines = monthFileLines(parseAnswer(text));
		if (monthLines === null) {
			throw new SyncFailure(unreadable);
		}
		return monthLines;
	});
	return byMonth.flat();
}
