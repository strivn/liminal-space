import { answerAsk } from "./ask.ts";
import type { Env, RequestLog } from "./env.ts";
import { answerLogs } from "./logs.ts";
import { answerMcpMessage } from "./mcp.ts";
import { runNotifications } from "./notify.ts";
import {
	answerComments,
	answerFeedback,
	answerOwnerLogs,
	answerOwnerPushKey,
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

const ROUTES: Route[] = [
	{
		path: "/liminal-space/api/sync/push",
		auth: "sync",
		methods: { POST: { handler: answerPush } },
	},
	{
		path: "/liminal-space/api/sync/requests",
		auth: "sync",
		methods: {
			GET: { handler: answerQueued },
			POST: { handler: answerRequestUpdate },
		},
	},
	{
		path: "/liminal-space/api/sync/logs",
		auth: "sync",
		methods: { POST: { handler: answerLogs } },
	},
	{
		path: "/liminal-space/api/sync/study",
		auth: "sync",
		methods: { POST: { handler: answerStudyPush } },
	},
	{
		path: "/liminal-space/mcp",
		auth: "connector",
		methods: { POST: { handler: answerMcpMessage } },
	},
	{
		path: "/liminal-space/api/owner/state",
		auth: "owner",
		methods: { GET: { handler: answerOwnerState } },
	},
	{
		path: "/liminal-space/api/owner/selected",
		auth: "owner",
		methods: { GET: { handler: answerOwnerSelected } },
	},
	{
		path: "/liminal-space/api/owner/logs",
		auth: "owner",
		methods: { GET: { handler: answerOwnerLogs } },
	},
	{
		path: "/liminal-space/api/owner/pdf",
		auth: "owner",
		methods: { GET: { handler: answerOwnerPdf } },
	},
	{
		path: "/liminal-space/api/owner/takeaways",
		auth: "owner",
		methods: { POST: { handler: answerTakeaway } },
	},
	{
		path: "/liminal-space/api/owner/read",
		auth: "owner",
		methods: { POST: { handler: answerRead } },
	},
	{
		path: "/liminal-space/api/owner/tags",
		auth: "owner",
		methods: { POST: { handler: answerTags } },
	},
	{
		path: "/liminal-space/api/owner/feedback",
		auth: "owner",
		methods: { POST: { handler: answerFeedback } },
	},
	{
		path: "/liminal-space/api/owner/standouts",
		auth: "owner",
		methods: { POST: { handler: answerStandout } },
	},
	{
		path: "/liminal-space/api/owner/comments",
		auth: "owner",
		methods: { POST: { handler: answerComments } },
	},
	{
		path: "/liminal-space/api/owner/ask",
		auth: "owner",
		methods: { POST: { handler: answerAsk } },
	},
	{
		path: "/liminal-space/api/owner/push",
		auth: "owner",
		methods: {
			GET: { handler: answerOwnerPushKey },
			POST: { handler: answerPushSubscription },
		},
	},
	{
		path: "/liminal-space/api/owner/push/off",
		auth: "owner",
		methods: { POST: { handler: answerPushRemoval } },
	},
];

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
