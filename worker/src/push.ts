import { entryProblems } from "../../shared/entry-checks.ts";
import { isJsonObject, type JsonObject } from "../../shared/narrow.ts";
import {
	MAX_BODY_BYTES,
	MAX_ENTRIES,
	type PushAnswer,
	type PushItem,
	type PushResult,
} from "../../shared/push-protocol.ts";
import { hasText, isDay } from "../../shared/text.ts";
import {
	counter,
	MAX_BOUND_VALUES,
	MAX_STATEMENTS,
	type QueryCost,
	runBatch,
} from "./d1.ts";
import type { Env, RequestLog } from "./env.ts";
import {
	BodyProblem,
	readJson,
	refuse,
	refuseBody,
	tryAgain,
} from "./respond.ts";

const INSERT_SQL =
	"INSERT INTO entries (id, date, seq, json, updated) " +
	"VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM entries), ?3, ?4) " +
	"ON CONFLICT(id) DO NOTHING";
const UPDATE_SQL =
	"UPDATE entries SET json = ?1, updated = ?2 WHERE id = ?3 AND json = ?4";

type IdGroup = {
	id: string;
	date: string;
	positions: number[];
	entries: JsonObject[];
};

type Judgement = {
	outcomes: PushResult[];
	write: "insert" | "update" | "none";
	json: string;
	leftOut: number;
};

const MAX_ENTRY_BYTES = 256 * 1024;

function isStorable(
	merged: JsonObject,
	storedType: unknown,
	fillType: unknown,
) {
	return (
		storedType === fillType &&
		entryProblems(merged, "check").length === 0 &&
		new TextEncoder().encode(JSON.stringify(merged)).byteLength <=
			MAX_ENTRY_BYTES
	);
}

function judge(group: IdGroup, storedJson: string | null): Judgement {
	const outcomes: PushResult[] = [];
	let current: JsonObject | null = null;
	if (storedJson !== null) {
		const stored: unknown = JSON.parse(storedJson);
		if (!isJsonObject(stored)) {
			throw new Error(`the stored entry ${group.id} is not an object`);
		}
		current = Object.assign(Object.create(null), stored);
	}
	let filledAny = false;
	let leftOut = 0;
	for (const entry of group.entries) {
		if (current === null) {
			outcomes.push({ id: group.id, outcome: "added" });
			current = Object.assign(Object.create(null), entry);
			continue;
		}
		const base: JsonObject = current;
		const fields = Object.keys(entry).filter(
			(key) => !Object.hasOwn(base, key),
		);
		const merged: JsonObject = Object.assign(Object.create(null), base);
		for (const key of fields) {
			merged[key] = entry[key];
		}
		if (fields.length === 0) {
			outcomes.push({ id: group.id, outcome: "already there" });
		} else if (!isStorable(merged, base.type, entry.type)) {
			outcomes.push({ id: group.id, outcome: "already there" });
			leftOut += 1;
		} else {
			outcomes.push({ id: group.id, outcome: "filled", fields: fields });
			current = merged;
			filledAny = true;
		}
	}
	const json = JSON.stringify(current);
	if (storedJson === null) {
		return {
			outcomes: outcomes,
			write: "insert",
			json: json,
			leftOut: leftOut,
		};
	}
	if (filledAny) {
		return {
			outcomes: outcomes,
			write: "update",
			json: json,
			leftOut: leftOut,
		};
	}
	return { outcomes: outcomes, write: "none", json: json, leftOut: leftOut };
}

export async function push(
	db: D1Database,
	items: PushItem[],
	count: (cost: QueryCost) => void,
): Promise<PushAnswer & { fillsLeftOut: number }> {
	const leftOutById = new Map<string, number>();
	let used = 0;
	const runWithinLimit = (statements: D1PreparedStatement[]) => {
		if (used + statements.length > MAX_STATEMENTS) {
			throw new Error(
				`the push would run more than ${MAX_STATEMENTS} database statements`,
			);
		}
		used += statements.length;
		return runBatch<{ id: string; json: string }>(db, statements, count);
	};

	const lookUp = async (ids: string[]) => {
		const statements: D1PreparedStatement[] = [];
		for (let start = 0; start < ids.length; start += MAX_BOUND_VALUES) {
			const chunk = ids.slice(start, start + MAX_BOUND_VALUES);
			const marks = chunk.map(() => "?").join(", ");
			const sql = `SELECT id, json FROM entries WHERE id IN (${marks})`;
			statements.push(db.prepare(sql).bind(...chunk));
		}
		const found = new Map<string, string>();
		if (statements.length === 0) {
			return found;
		}
		for (const answer of await runWithinLimit(statements)) {
			for (const row of answer.results) {
				found.set(row.id, row.json);
			}
		}
		return found;
	};

	const results: PushResult[] = [];
	const groups = new Map<string, IdGroup>();
	for (let k = 0; k < items.length; k++) {
		const item: unknown = items[k];
		if (!isJsonObject(item)) {
			results[k] = {
				id: null,
				outcome: "refused",
				problems: ["item is not an object"],
			};
			continue;
		}
		const entry = item.entry;
		const problems: string[] = [];
		if (!isDay(item.date)) {
			problems.push("date must be YYYY-MM-DD");
		}
		for (const problem of entryProblems(entry, "check")) {
			problems.push(problem);
		}
		if (problems.length > 0) {
			let id: string | null = null;
			if (isJsonObject(entry) && hasText(entry.id)) {
				id = entry.id;
			}
			results[k] = { id: id, outcome: "refused", problems: problems };
			continue;
		}
		if (
			!isJsonObject(entry) ||
			typeof entry.id !== "string" ||
			typeof item.date !== "string"
		) {
			throw new Error("an entry passed its checks without a text id or date");
		}
		let group = groups.get(entry.id);
		if (group === undefined) {
			group = { id: entry.id, date: item.date, positions: [], entries: [] };
			groups.set(entry.id, group);
		}
		group.positions.push(k);
		group.entries.push(entry);
	}

	let pending = Array.from(groups.values());
	let stored = await lookUp(Array.from(groups.keys()));
	while (pending.length > 0) {
		const now = new Date().toISOString();
		const writes: D1PreparedStatement[] = [];
		const writers: IdGroup[] = [];
		for (const group of pending) {
			const storedJson = stored.get(group.id) || null;
			const judgement = judge(group, storedJson);
			leftOutById.set(group.id, judgement.leftOut);
			for (let i = 0; i < group.positions.length; i++) {
				const position = group.positions[i];
				const outcome = judgement.outcomes[i];
				if (position !== undefined && outcome !== undefined) {
					results[position] = outcome;
				}
			}
			if (judgement.write === "insert") {
				writes.push(
					db
						.prepare(INSERT_SQL)
						.bind(group.id, group.date, judgement.json, now),
				);
				writers.push(group);
			} else if (judgement.write === "update") {
				writes.push(
					db
						.prepare(UPDATE_SQL)
						.bind(judgement.json, now, group.id, storedJson),
				);
				writers.push(group);
			}
		}
		if (writes.length === 0) {
			break;
		}
		// biome-ignore lint/performance/noAwaitInLoops: a round runs only for the writes the round before lost
		const answers = await runWithinLimit(writes);
		const lost: IdGroup[] = [];
		for (let i = 0; i < writers.length; i++) {
			const answer = answers[i];
			const writer = writers[i];
			if (answer !== undefined && writer !== undefined) {
				if (answer.meta.changes === 0) {
					lost.push(writer);
				}
			}
		}
		if (lost.length > 0) {
			stored = await lookUp(lost.map((group) => group.id));
		}
		pending = lost;
	}
	let fillsLeftOut = 0;
	for (const leftOut of leftOutById.values()) {
		fillsLeftOut += leftOut;
	}
	return { results: results, fillsLeftOut: fillsLeftOut };
}

export async function answerPush(
	request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	let body: unknown;
	try {
		body = await readJson(request, MAX_BODY_BYTES);
	} catch (error) {
		if (!(error instanceof BodyProblem)) {
			throw error;
		}
		if (error.status === 413) {
			return refuseBody(log, error);
		}
		return refuse(log, 400, "bad request", error.message);
	}
	if (!isJsonObject(body) || !Array.isArray(body.entries)) {
		return refuse(log, 400, "bad request", 'body has no "entries" list');
	}
	if (body.entries.length > MAX_ENTRIES) {
		return refuse(log, 413, "too large", `more than ${MAX_ENTRIES} entries`);
	}
	const items = body.entries as PushItem[];

	try {
		const answer = await push(env.DB, items, counter(log));
		if (answer.fillsLeftOut > 0) {
			log.reason = `${answer.fillsLeftOut} fills left out`;
		}
		return Response.json({ results: answer.results });
	} catch (error) {
		return tryAgain(log, "push failed", error);
	}
}
