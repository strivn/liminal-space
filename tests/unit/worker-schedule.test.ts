// How the Worker dispatches GitHub workflows on schedule and for queued add requests (worker/src/schedule.ts).
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { workerModule } from "../support/owner-worker.ts";

type ScheduleModule = {
	DISPATCH_TIMEOUT_MS: number;
	dispatchWorkflow(
		env: unknown,
		workflow: string,
		what: string,
	): Promise<{ status: number; reason?: string }>;
};

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

test("a GitHub dispatch that does not answer within its time limit aborts and returns status 0", async () => {
	const schedule = await workerModule<ScheduleModule>("schedule.ts");
	const secret = `dispatch-${crypto.randomUUID()}`;
	vi.useFakeTimers();
	// Tie timeout to fake clock.
	if (AbortSignal.timeout.toString().includes("setWeakAbortSignalTimeout")) {
		vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
			const controller = new AbortController();
			setTimeout(
				() =>
					controller.abort(
						new DOMException(
							"The operation was aborted due to timeout",
							"TimeoutError",
						),
					),
				ms,
			);
			return controller.signal;
		});
	}
	let aborted = false;
	vi.stubGlobal(
		"fetch",
		(_input: string | URL | Request, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				const signal = init?.signal;
				if (!signal) {
					return;
				}
				signal.addEventListener(
					"abort",
					() => {
						aborted = true;
						reject(signal.reason);
					},
					{ once: true },
				);
			}),
	);

	let result: { status: number; reason?: string } | null = null;
	const pending = schedule
		.dispatchWorkflow(
			{
				GITHUB_API: "https://api.github.com",
				GITHUB_REPOSITORY: "strivn/liminal-space",
				GITHUB_DISPATCH_TOKEN: secret,
			},
			"scout.yml",
			"the scout",
		)
		.then((value) => {
			result = value;
		});

	await vi.advanceTimersByTimeAsync(schedule.DISPATCH_TIMEOUT_MS - 1);
	assert.equal(aborted, false);
	assert.equal(result, null);

	await vi.advanceTimersByTimeAsync(1);
	assert.equal(aborted, true);
	await pending;
	assert.deepEqual(result, {
		status: 0,
		reason:
			"the scout couldn't be dispatched: GitHub couldn't be reached (TimeoutError)",
	});
	assert.equal(JSON.stringify(result).includes(secret), false);
});
