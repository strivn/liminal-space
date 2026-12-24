import type { ScoutLog } from "../../shared/log-protocol.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import type { renderLogMarkdown } from "./claude-markdown.ts";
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

// The run's own line comes first
function outcomeWord(log: string): string | null {
	const found = /^- Outcome: (success|failed)/m.exec(log);
	if (found === null) return null;
	return found[1] === "success" ? "Worked" : "Failed";
}

type Render = typeof renderLogMarkdown | null;

// Null: show logs as text
async function loadRenderer(): Promise<Render> {
	try {
		return (await import("./claude-markdown.js")).renderLogMarkdown;
	} catch (error) {
		console.error("The Markdown renderer did not load:", error);
		return null;
	}
}

function logNode(log: string, render: Render): HTMLElement {
	if (render === null) return el("pre", { class: "scout-log__text" }, log);
	const box = el("div", { class: "scout-log__text" });
	box.append(render(log));
	return box;
}

function runNode(run: ScoutLog, newest: boolean, render: Render): HTMLElement {
	const heading = [dayLabel(run.date), outcomeWord(run.log), `run ${run.id}`]
		.filter((part) => part !== null)
		.join(" · ");
	const section = el(
		"details",
		{ class: "scout-log" },
		el("summary", null, el("h3", { class: "scout-log__date" }, heading)),
		logNode(run.log, render),
	);
	section.open = newest;
	return section;
}

function body(runs: ScoutLog[] | null, render: Render): HTMLElement[] {
	if (runs === null) return [status("warning", LOGS_FAILED)];
	if (runs.length === 0)
		return [
			el("p", { class: "scout-logs__none" }, "No runs in the last 30 days"),
		];
	return runs.map((run, index) => runNode(run, index === 0, render));
}

// False when the read failed
export async function showScoutLogs(root: HTMLElement): Promise<boolean> {
	const runs = await loadScoutLogs();
	const render = runs?.length ? await loadRenderer() : null;
	root.replaceChildren(el("h2", null, VIEW_NAMES.logs), ...body(runs, render));
	if (runs === null) announce(LOGS_FAILED, "quiet", NOTICE_MS);
	return runs !== null;
}
