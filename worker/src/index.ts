import { answerAsk } from "./ask.ts";
import type { Env, RequestLog } from "./env.ts";
import { answerLogs } from "./logs.ts";
import { answerMcpMessage } from "./mcp/protocol.ts";
import { answerPushKey, runNotifications } from "./notify.ts";
import {
	answerComments,
	answerFeedback,
	answerOwnerLogs,
	answerOwnerSelected,
	answerOwnerState,
	answerPushRemoval,
	answerPushSubscription,
	answerRead,
	answerStandout,
	answerTags,
	answerTakeaway,
} from "./owner/handlers.ts";
import { answerOwnerPdf } from "./owner/pdf.ts";
import { answerPush } from "./push.ts";
import { answerQueued, answerRequestUpdate, retryAdds } from "./requests.ts";
import { refuse } from "./respond.ts";
import { dispatch, type Route } from "./routes.ts";
import { runSchedule } from "./schedule.ts";
import { answerStudyPush } from "./study.ts";

function withNosniff(response: Response): Response {
	const answer = new Response(response.body, response);
	answer.headers.set("X-Content-Type-Options", "nosniff");
	return answer;
}

const ADD_RETRY_CRON = "*/15 * * * *";

const API = "/liminal-space/api";

const ROUTES: Route[] = [
	{ path: `${API}/sync/push`, auth: "sync", methods: { POST: answerPush } },
	{
		path: `${API}/sync/requests`,
		auth: "sync",
		methods: { GET: answerQueued, POST: answerRequestUpdate },
	},
	{ path: `${API}/sync/logs`, auth: "sync", methods: { POST: answerLogs } },
	{
		path: `${API}/sync/study`,
		auth: "sync",
		methods: { POST: answerStudyPush },
	},
	{
		path: "/liminal-space/mcp",
		auth: "connector",
		methods: { POST: answerMcpMessage },
	},
	...ownerRoutes({
		state: { GET: answerOwnerState },
		selected: { GET: answerOwnerSelected },
		logs: { GET: answerOwnerLogs },
		pdf: { GET: answerOwnerPdf },
		takeaways: { POST: answerTakeaway },
		read: { POST: answerRead },
		tags: { POST: answerTags },
		feedback: { POST: answerFeedback },
		standouts: { POST: answerStandout },
		comments: { POST: answerComments },
		ask: { POST: answerAsk },
		push: { GET: answerPushKey, POST: answerPushSubscription },
		"push/off": { POST: answerPushRemoval },
	}),
];

function ownerRoutes(routes: Record<string, Route["methods"]>): Route[] {
	return Object.entries(routes).map(([name, methods]) => ({
		path: `${API}/owner/${name}`,
		auth: "owner",
		methods: methods,
	}));
}

export const WORKER_PATHS = ROUTES.map((route) => route.path);

export default {
	async fetch(
		request: Request,
		env: Env,
		ctx: ExecutionContext,
	): Promise<Response> {
		const log: RequestLog = {
			method: request.method,
			path: new URL(request.url).pathname,
			status: 0,
			queries: 0,
			rowsRead: 0,
			rowsWritten: 0,
		};
		let response: Response;
		try {
			response = await dispatch(ROUTES, request, env, ctx, log);
		} catch (error) {
			let reason = "the Worker failed";
			if (error instanceof Error) {
				reason = `the Worker failed: ${error.name}`;
			}
			response = refuse(log, 500, "internal error", reason);
		}
		log.status = response.status;
		console.log(JSON.stringify(log));
		return withNosniff(response);
	},

	async scheduled(controller: ScheduledController, env: Env): Promise<void> {
		if (controller.cron === ADD_RETRY_CRON) {
			await retryAdds(controller.cron, env);
			try {
				await runNotifications(new Date(controller.scheduledTime), env);
			} catch (error) {
				let reason = "notifications failed";
				if (error instanceof Error) {
					reason += `: ${error.name}`;
				}
				console.log(JSON.stringify({ notify: "failed", reason: reason }));
			}
			return;
		}
		await runSchedule(controller.cron, env);
	},
} satisfies ExportedHandler<Env>;
