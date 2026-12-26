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

export type DatabaseAccess = {
	token: string;
	accountId: string;
	databaseId: string;
};

export function requiredEnvironment(name: string) {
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

export function databaseQuery(access: DatabaseAccess): DatabaseQuery {
	const apiBase = (process.env.CLOUDFLARE_API_BASE || DEFAULT_API_BASE).replace(
		/\/+$/,
		"",
	);
	const url = `${apiBase}/accounts/${access.accountId}/d1/database/${access.databaseId}/query`;
	const headers = {
		Authorization: `Bearer ${access.token}`,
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
		const monthLines: MonthLine[] = [];
		for (const row of rows) {
			if (
				!isJsonObject(row) ||
				typeof row.date !== "string" ||
				typeof row.json !== "string"
			) {
				throw new SyncFailure(DATABASE_UNREADABLE);
			}
			const entry = parseAnswer(row.json);
			if (entry === null) {
				throw new SyncFailure(DATABASE_UNREADABLE);
			}
			monthLines.push({ date: row.date, entries: [entry] });
		}
		return monthLines;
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
	const marks: FeedbackRow[] = [];
	for (const row of rows) {
		if (
			!isJsonObject(row) ||
			(row.mark !== "dislike" && row.mark !== "ok" && row.mark !== "like") ||
			typeof row.date !== "string" ||
			typeof row.json !== "string"
		) {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		marks.push({
			mark: row.mark,
			date: row.date,
			entry: parseAnswer(row.json),
		});
	}
	return marks;
}

export async function databaseStandouts(
	query: DatabaseQuery,
): Promise<StandoutRow[]> {
	const rows = await query(
		"SELECT standouts.date, standouts.note, entries.json FROM standouts " +
			"JOIN entries ON entries.id = standouts.entry_id WHERE standouts.date IS NOT NULL",
		[],
	);
	const marked: StandoutRow[] = [];
	for (const row of rows) {
		if (
			!isJsonObject(row) ||
			typeof row.date !== "string" ||
			typeof row.note !== "string" ||
			typeof row.json !== "string"
		) {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		marked.push({
			entry: parseAnswer(row.json),
			date: row.date,
			note: row.note,
		});
	}
	return marked;
}

export async function readMarkIds(query: DatabaseQuery): Promise<string[]> {
	const ids: string[] = [];
	for (const row of await query("SELECT entry_id FROM read_state", [])) {
		if (!isJsonObject(row) || typeof row.entry_id !== "string") {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		ids.push(row.entry_id);
	}
	return ids.sort();
}

export async function countPapersToday(
	query: DatabaseQuery,
	today: string,
): Promise<number> {
	const rows = await query("SELECT json FROM entries WHERE date = ?", [today]);
	let papers = 0;
	for (const row of rows) {
		if (!isJsonObject(row) || typeof row.json !== "string") {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		const entry = parseAnswer(row.json);
		if (entry === null) {
			throw new SyncFailure(DATABASE_UNREADABLE);
		}
		// Ad hoc and surprise excluded
		if (
			isJsonObject(entry) &&
			entry.type === "paper" &&
			entry.ad_hoc !== true &&
			entry.pick !== "surprise"
		) {
			papers += 1;
		}
	}
	return papers;
}

export function databaseAccessFromEnvironment(): DatabaseAccess {
	return {
		token: requiredEnvironment("CLOUDFLARE_API_TOKEN"),
		accountId: requiredEnvironment("CLOUDFLARE_ACCOUNT_ID"),
		databaseId: requiredEnvironment("D1_DATABASE_ID"),
	};
}
