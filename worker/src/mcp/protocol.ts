import {
	MAX_MCP_BODY_BYTES,
	PROTOCOL_VERSIONS,
} from "../../../shared/connector-protocol.ts";
import { isJsonObject, type JsonObject } from "../../../shared/narrow.ts";
import { countedDb } from "../d1.ts";
import type { Env, RequestLog } from "../env.ts";
import { BodyProblem, json, readJson, refuseBody } from "../respond.ts";
import { addLinksTool, addPapersTool, getAddResultsTool } from "./add.ts";
import { getDigestTool, getReadingDaysTool } from "./digest.ts";
import { searchTool } from "./search.ts";
import { proposeTakeawayTool } from "./takeaway.ts";
import { BadParams, type Tool, type ToolAnswer } from "./tool.ts";

export const TOOLS: Tool[] = [
	addPapersTool,
	addLinksTool,
	searchTool,
	getDigestTool,
	getReadingDaysTool,
	getAddResultsTool,
	proposeTakeawayTool,
];

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

type RpcId = string | number;

function rpcResult(id: RpcId, result: unknown) {
	return json({ jsonrpc: "2.0", id: id, result: result });
}

function rpcError(
	log: RequestLog,
	id: RpcId | null,
	code: number,
	message: string,
) {
	log.reason = message;
	let status = 200;
	if (id === null) {
		status = 400;
	}
	return json(
		{ jsonrpc: "2.0", id: id, error: { code: code, message: message } },
		status,
	);
}

async function callTool(
	id: RpcId,
	params: unknown,
	env: Env,
	log: RequestLog,
): Promise<Response> {
	if (!isJsonObject(params) || typeof params.name !== "string") {
		return rpcError(log, id, INVALID_PARAMS, "tools/call needs a tool name");
	}
	let args: JsonObject = {};
	if (params.arguments !== undefined) {
		if (!isJsonObject(params.arguments)) {
			return rpcError(log, id, INVALID_PARAMS, "arguments must be an object");
		}
		args = params.arguments;
	}
	const name = params.name;
	const tool = TOOLS.find((each) => each.name === name);
	if (tool === undefined) {
		return rpcError(log, id, INVALID_PARAMS, "unknown tool");
	}

	let answer: ToolAnswer;
	try {
		answer = await tool.run(args, {
			env: env,
			db: countedDb(env.DB, log),
			log: log,
		});
	} catch (error) {
		if (error instanceof BadParams) {
			return rpcError(log, id, INVALID_PARAMS, error.message);
		}
		const response = rpcError(
			log,
			id,
			INTERNAL_ERROR,
			"the database failed; try again",
		);
		log.reason = "the database failed";
		if (error instanceof Error) {
			log.reason = `the database failed: ${error.message}`;
		}
		return response;
	}
	const result: JsonObject = { content: [{ type: "text", text: answer.text }] };
	if (answer.isError) {
		result.isError = true;
	}
	return rpcResult(id, result);
}

function pageRequestReason(request: Request): string | null {
	if (request.headers.get("Origin") !== null) {
		return "a request carrying an Origin";
	}
	const contentType = request.headers.get("Content-Type") || "";
	const mediaType = (contentType.split(";")[0] || "").trim().toLowerCase();
	if (mediaType !== "application/json") {
		return "Content-Type is not application/json";
	}
	return null;
}

export async function answerMcpMessage(
	request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	const refusal = pageRequestReason(request);
	if (refusal !== null) {
		log.reason = refusal;
		return new Response("forbidden", { status: 403 });
	}
	let message: unknown;
	try {
		message = await readJson(request, MAX_MCP_BODY_BYTES);
	} catch (error) {
		if (!(error instanceof BodyProblem)) {
			throw error;
		}
		if (error.status === 413) {
			return refuseBody(log, error);
		}
		return rpcError(log, null, PARSE_ERROR, error.message);
	}
	if (!isJsonObject(message) || message.jsonrpc !== "2.0") {
		return rpcError(
			log,
			null,
			INVALID_REQUEST,
			"body is not one JSON-RPC message",
		);
	}

	const id = message.id;
	const isAnswer =
		message.method === undefined &&
		(message.result !== undefined || message.error !== undefined);
	if (id === undefined || isAnswer) {
		return new Response(null, { status: 202 });
	}
	if (typeof id !== "string" && typeof id !== "number") {
		return rpcError(log, null, INVALID_REQUEST, "id must be text or a number");
	}
	if (typeof message.method !== "string") {
		return rpcError(log, id, INVALID_REQUEST, "method must be text");
	}

	const method = message.method;
	const version = request.headers.get("MCP-Protocol-Version");
	if (
		method !== "initialize" &&
		version !== null &&
		!PROTOCOL_VERSIONS.includes(version)
	) {
		return rpcError(
			log,
			null,
			INVALID_REQUEST,
			"unsupported MCP-Protocol-Version",
		);
	}

	if (method === "initialize") {
		let agreed = PROTOCOL_VERSIONS[0];
		if (agreed === undefined) {
			throw new Error("PROTOCOL_VERSIONS is empty");
		}
		if (
			isJsonObject(message.params) &&
			typeof message.params.protocolVersion === "string" &&
			PROTOCOL_VERSIONS.includes(message.params.protocolVersion)
		) {
			agreed = message.params.protocolVersion;
		}
		return rpcResult(id, {
			protocolVersion: agreed,
			capabilities: { tools: { listChanged: false } },
			serverInfo: { name: "liminal-space", version: "1.0.0" },
		});
	}
	if (method === "ping") {
		return rpcResult(id, {});
	}
	if (method === "tools/list") {
		const listed = TOOLS.map((tool) => ({
			name: tool.name,
			description: tool.description,
			inputSchema: tool.inputSchema,
			annotations: tool.annotations,
		}));
		return rpcResult(id, { tools: listed });
	}
	if (method === "tools/call") {
		return callTool(id, message.params, env, log);
	}
	return rpcError(log, id, METHOD_NOT_FOUND, "method not found");
}
