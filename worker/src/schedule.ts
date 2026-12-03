import type { Env } from "./env.ts";

const REF = "main";
const API_VERSION = "2022-11-28";
// How long a workflow dispatch waits for GitHub to answer.
export const DISPATCH_TIMEOUT_MS = 10_000;

type ScheduleLog = { cron: string; status: number; reason?: string };

type Dispatch = { status: number; reason?: string };

export async function dispatchWorkflow(
	env: Env,
	workflow: string,
	what: string,
): Promise<Dispatch> {
	const api = env.GITHUB_API.replace(/\/+$/, "");
	const url = `${api}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/${workflow}/dispatches`;

	try {
		const response = await fetch(url, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
				Accept: "application/vnd.github+json",
				"Content-Type": "application/json",
				"User-Agent": "liminal-space-worker",
				"X-GitHub-Api-Version": API_VERSION,
			},
			body: JSON.stringify({ ref: REF }),
			signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
		});
		const { ok, status } = response;
		await response.body?.cancel();
		if (!ok) {
			return {
				status: status,
				reason: `${what} couldn't be dispatched: GitHub answered ${status}`,
			};
		}
		return { status: status };
	} catch (error) {
		let reason = `${what} couldn't be dispatched: GitHub couldn't be reached`;
		if (error instanceof Error) {
			reason += ` (${error.name})`;
		}
		return { status: 0, reason: reason };
	}
}

export async function runSchedule(cron: string, env: Env): Promise<void> {
	const dispatch = await dispatchWorkflow(env, "scout.yml", "the scout");
	const log: ScheduleLog = { cron: cron, status: dispatch.status };
	if (dispatch.reason !== undefined) {
		log.reason = dispatch.reason;
	}
	console.log(JSON.stringify(log));
}
