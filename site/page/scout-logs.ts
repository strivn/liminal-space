import type { ScoutLog } from "../../shared/log-protocol.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { fetchJson } from "./data.ts";
import { dayLabel } from "./days.ts";
import { announce, el, NOTICE_MS, status } from "./dom.ts";
import { VIEW_NAMES } from "./selected.ts";

const LOGS_PATH = "../api/owner/logs";
const LOGS_FAILED = "Couldn't load the scout logs";

async function loadScoutLogs(): Promise<ScoutLog[] | null> {
	const answer = await fetchJson(LOGS_PATH);
	const json = answer.json;
	if (answer.status !== 200 || !isJsonObject(json) || !Array.isArray(json.logs))
		return null;
	const runs: ScoutLog[] = [];
	for (const run of json.logs) {
		if (
			isJsonObject(run) &&
			typeof run.id === "string" &&
			typeof run.date === "string" &&
			typeof run.log === "string" &&
			typeof run.updated === "string"
		)
			runs.push({
				id: run.id,
				date: run.date,
				log: run.log,
				updated: run.updated,
			});
	}
	return runs;
}

function runNode(run: ScoutLog): HTMLElement {
	return el(
		"section",
		{ class: "scout-log" },
		el(
			"h3",
			{ class: "scout-log__date" },
			`${dayLabel(run.date)} · run ${run.id}`,
		),
		el("pre", { class: "scout-log__text" }, run.log),
	);
}

function body(runs: ScoutLog[] | null): HTMLElement[] {
	if (runs === null) return [status("warning", LOGS_FAILED)];
	if (runs.length === 0)
		return [
			el("p", { class: "scout-logs__none" }, "No runs in the last 30 days"),
		];
	return runs.map(runNode);
}

// False when the read failed
export async function showScoutLogs(root: HTMLElement): Promise<boolean> {
	const runs = await loadScoutLogs();
	root.replaceChildren(el("h2", null, VIEW_NAMES.logs), ...body(runs));
	if (runs === null) announce(LOGS_FAILED, "quiet", NOTICE_MS);
	return runs !== null;
}
