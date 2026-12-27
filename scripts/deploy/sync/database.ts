import { isJsonObject } from "../../../shared/narrow.ts";
import type { MonthLine } from "../../../shared/site-data-shape.ts";
import { FEEDBACK_DAYS, type FeedbackRow } from "../../lib/feedback.ts";
import { daysBefore, jakartaToday } from "../../lib/run-date.ts";
import type { StandoutRow } from "../../lib/standouts.ts";
import {
	mapInBatches,
	parseAnswer,
	requestWithRetry,
	SyncFailure,
} from "../site-requests.ts";

const DEFAULT_API_BASE = "https://api.cloudflare.com/client/v4";

function requiredEnvironment(name: string) {
	const value = process.env[name] || "";
	if (!value) {
		throw new SyncFailure(`${name} must be set`);
	}
	return value;
}

function nextMonth(month: string) {
	const year = Number(month.slice(0, 4));
	const monthNumber = Number(month.slice(5, 7));
	if (monthNumber === 12) {
		return `${String(year + 1).padStart(4, "0")}-01`;
	}
	return `${month.slice(0, 4)}-${String(monthNumber + 1).padStart(2, "0")}`;
}

export type DatabaseQuery = (
	sql: string,
	params: string[],
) => Promise<unknown[]>;

export const DATABASE_UNREADABLE = "Cloudflare's API answer can't be read";

export function databaseQuery(): DatabaseQuery {
	const token = requiredEnvironment("CLOUDFLARE_API_TOKEN");
	const accountId = requiredEnvironment("CLOUDFLARE_ACCOUNT_ID");
	const databaseId = requiredEnvironment("D1_DATABASE_ID");
	const apiBase = (process.env.CLOUDFLARE_API_BASE || DEFAULT_API_BASE).replace(
		/\/+$/,
		"",
	);
	const url = `${apiBase}/accounts/${accountId}/d1/database/${databaseId}/query`;
	const headers = {
		Authorization: `Bearer ${token}`,
		"Content-Type": "application/json",
	};
	return async (sql: string, params: string[]) => {
		const text = await requestWithRetry(
			url,
			{
				method: "POST",
				headers: headers,
				body: JSON.stringify({ sql: sql, params: params }),
			},
			"pull",
			"Cloudflare's API",
		);
		const answer = parseAnswer(text);
		if (
			!isJsonObject(answer) ||
			answer.success !== true ||
			!Array.isArray(answer.result)
		) {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		const first: unknown = answer.result[0];
		if (!isJsonObject(first) || !Array.isArray(first.results)) {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		const rows: unknown[] = first.results;
		return rows;
	};
}

// Named columns must be text
export function textRows<Column extends string>(
	rows: unknown[],
	...columns: Column[]
): Record<Column, string>[] {
	const isTextRow = (row: unknown): row is Record<Column, string> =>
		isJsonObject(row) &&
		columns.every((column) => typeof row[column] === "string");
	if (!rows.every(isTextRow)) {
		throw new SyncFailure(DATABASE_UNREADABLE);
	}
	return rows;
}

function storedEntry(json: string): unknown {
	const entry = parseAnswer(json);
	if (entry === null) {
		throw new SyncFailure(DATABASE_UNREADABLE);
	}
	return entry;
}

export async function databaseLines(
	query: DatabaseQuery,
): Promise<MonthLine[]> {
	const boundsRows = await query(
		"SELECT (SELECT MIN(date) FROM entries) AS first_date, (SELECT MAX(date) FROM entries) AS last_date",
		[],
	);
	const bounds = boundsRows[0];
	if (
		!isJsonObject(bounds) ||
		typeof bounds.first_date !== "string" ||
		typeof bounds.last_date !== "string"
	) {
		return [];
	}

	const lastMonth = bounds.last_date.slice(0, 7);
	let month = bounds.first_date.slice(0, 7);
	if (!/^\d{4}-\d{2}$/.test(month) || !/^\d{4}-\d{2}$/.test(lastMonth)) {
		throw new SyncFailure(DATABASE_UNREADABLE);
	}
	const months: [string, string][] = [];
	while (month <= lastMonth) {
		const after = nextMonth(month);
		months.push([month, after]);
		month = after;
	}
	const byMonth = await mapInBatches(months, async ([start, after]) => {
		const rows = await query(
			"SELECT id, date, json FROM entries WHERE date >= ? AND date < ? ORDER BY seq",
			[start, after],
		);
		return textRows(rows, "date", "json").map((row) => ({
			date: row.date,
			entries: [storedEntry(row.json)],
		}));
	});
	return byMonth.flat();
}

export async function databaseFeedback(
	query: DatabaseQuery,
): Promise<FeedbackRow[]> {
	const rows = await query(
		"SELECT feedback.mark, feedback.date, entries.json FROM feedback " +
			"JOIN entries ON entries.id = feedback.entry_id WHERE feedback.date >= ?",
		[daysBefore(jakartaToday(), FEEDBACK_DAYS)],
	);
	return textRows(rows, "mark", "date", "json").map(({ mark, date, json }) => {
		if (mark !== "dislike" && mark !== "ok" && mark !== "like") {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		return { mark: mark, date: date, entry: parseAnswer(json) };
	});
}

export async function databaseStandouts(
	query: DatabaseQuery,
): Promise<StandoutRow[]> {
	const rows = await query(
		"SELECT standouts.date, standouts.note, entries.json FROM standouts " +
			"JOIN entries ON entries.id = standouts.entry_id WHERE standouts.date IS NOT NULL",
		[],
	);
	return textRows(rows, "date", "note", "json").map(({ date, note, json }) => ({
		entry: parseAnswer(json),
		date: date,
		note: note,
	}));
}

export async function readMarkIds(query: DatabaseQuery): Promise<string[]> {
	const rows = await query("SELECT entry_id FROM read_state", []);
	return textRows(rows, "entry_id")
		.map((row) => row.entry_id)
		.sort();
}

export async function countPapersToday(
	query: DatabaseQuery,
	today: string,
): Promise<number> {
	const rows = await query("SELECT json FROM entries WHERE date = ?", [today]);
	const entries = textRows(rows, "json").map((row) => storedEntry(row.json));
	// Ad hoc and surprise excluded
	return entries.filter(
		(entry) =>
			isJsonObject(entry) &&
			entry.type === "paper" &&
			entry.ad_hoc !== true &&
			entry.pick !== "surprise",
	).length;
}
