import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { JWK, JWTPayload } from "jose";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { TestHarness } from "wrangler";
import { changedEntries, requestsOf } from "../../scripts/deploy/sync/push.ts";
import type { JsonObject } from "../../shared/narrow.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import {
	createPushService,
	newVapidKeys,
	type PushService,
} from "../fixtures/web-push-device.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");

// Random secret, no chance matches
const SYNC_AUD = "test-sync-audience";
const OWNER_AUD = "test-owner-audience";
const MCP_AUD = "test-mcp-audience";
const SYNC_CLIENT_ID = "test-sync-client.access";
const SYNC_CLIENT_SECRET = `SECRET-${crypto.randomBytes(12).toString("hex")}`;
export const OWNER_EMAIL = "owner@example.com";

const PUSH_PATH = "/liminal-space/api/sync/push";

const GITHUB_DISPATCH_TOKEN = `test-dispatch-${crypto.randomBytes(12).toString("hex")}`;

const VAPID_KEYS = newVapidKeys();
const VAPID_PUBLIC_KEY = VAPID_KEYS.publicKey;
const VAPID_PRIVATE_KEY = VAPID_KEYS.privateKey;

const GITHUB_API_PREFIX = "/repos/";
const PUSH_PREFIX = "/wpush/";

type GithubRequest = {
	method: string;
	path: string;
	headers: http.IncomingHttpHeaders;
	body: string;
};

const ANTHROPIC_API_PREFIX = "/v1/";

type AnthropicRequest = {
	method: string;
	path: string;
	headers: http.IncomingHttpHeaders;
	body: unknown;
};

// Stand-in pauses until released
export type Gate = {
	atPiece: number;
	reached: Promise<void>;
	markReached: () => void;
	released: Promise<void>;
	release: () => void;
};

export function makeGate(atPiece: number): Gate {
	let markReached = () => {};
	let release = () => {};
	const reached = new Promise<void>((resolve) => {
		markReached = resolve;
	});
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	return {
		atPiece: atPiece,
		reached: reached,
		markReached: markReached,
		released: released,
		release: release,
	};
}

export type AnthropicBlock =
	| { type: "text"; text: string }
	| { type: "server_tool_use"; name: "web_search" | "web_fetch" };
export type AnthropicTurn = {
	blocks: AnthropicBlock[];
	stopReason: "end_turn" | "pause_turn";
};
export type AnthropicAnswer =
	| { kind: "text" | "cut"; pieces: string[]; gate: Gate | null }
	| { kind: "turns"; turns: AnthropicTurn[] }
	| {
			kind: "error";
			status: number;
			type: string;
			message: string;
			code?: string;
	  };

export type SigningKey = {
	kid: string;
	privateKey: CryptoKey;
	publicKey: CryptoKey;
	jwk: JWK;
};

type SiteRequest = {
	method: string;
	path: string;
	bytes: number;
	items: unknown[] | null;
	status: number | null;
	answeredBy: "access" | "worker" | null;
};

// Copied: Worker types aren't loaded
export type RequestLog = {
	method: string;
	path: string;
	status: number;
	reason?: string;
	queries: number;
	rowsRead: number;
	rowsWritten: number;
};

type D1Result = {
	results: unknown[];
	meta: { rows_read: number; rows_written: number; changes: number };
};
type D1Statement = {
	bind(...values: unknown[]): D1Statement;
	all(): Promise<D1Result>;
	run(): Promise<D1Result>;
};
export type D1 = {
	prepare(query: string): D1Statement;
	batch(statements: D1Statement[]): Promise<D1Result[]>;
};

type AccessAnswer = {
	status: number;
	first: number | null;
	answered: number;
};

type Launched = { url: string; db: D1; close: () => Promise<void> };

type PushRefusal = { ids: string[]; problem: string };

export type Cloud = {
	accessUrl: string;
	published: SigningKey[];
	keyFetches: number;
	keysStatus: number;
	accessAnswer: AccessAnswer | null;
	requests: SiteRequest[];
	cooldownSeconds: string | null;
	siteOrigin: string | null;
	assetsDir: string | null;
	migrationsDir: string | null;
	environment: string | null;
	apiRequests: ApiRequest[];
	apiStatus: number | null;
	githubStatus: number;
	githubRequests: GithubRequest[];
	anthropicKey: string | null;
	anthropicAnswer: AnthropicAnswer;
	anthropicRequests: AnthropicRequest[];
	push: PushService;
	pushRefusal: PushRefusal | null;
	tempDirs: string[];
	starting: Promise<void> | null;
	harness: TestHarness | null;
	// Used instead of the harness
	launch: ((bindings: Record<string, string>) => Promise<Launched>) | null;
	close: (() => Promise<void>) | null;
	workerUrl: string | null;
	db: D1 | null;
};

export type Answer = {
	status: number;
	body: string;
	allow: string | null;
	contentTypeOptions: string | null;
};

async function makeSigningKey(kid: string): Promise<SigningKey> {
	const pair = await generateKeyPair("RS256", { extractable: true });
	const jwk = await exportJWK(pair.publicKey);
	jwk.kid = kid;
	jwk.alg = "RS256";
	jwk.use = "sig";
	return {
		kid: kid,
		privateKey: pair.privateKey,
		publicKey: pair.publicKey,
		jwk: jwk,
	};
}

function nowSeconds(): number {
	return Math.floor(Date.now() / 1000);
}

export function syncClaims(cloud: Cloud): JWTPayload {
	const now = nowSeconds();
	return {
		aud: [SYNC_AUD],
		iss: cloud.accessUrl,
		common_name: SYNC_CLIENT_ID,
		type: "app",
		sub: "",
		iat: now,
		nbf: now,
		exp: now + 3600,
	};
}

export function ownerClaims(cloud: Cloud, email: string): JWTPayload {
	const claims = loginClaims(cloud, email);
	claims.aud = [OWNER_AUD];
	return claims;
}

function connectorClaims(cloud: Cloud, email: string): JWTPayload {
	const claims = loginClaims(cloud, email);
	claims.aud = [MCP_AUD, OWNER_AUD];
	return claims;
}

export function browserHeaders(token: string): {
	"Cf-Access-Jwt-Assertion": string;
	Cookie: string;
} {
	return {
		"Cf-Access-Jwt-Assertion": token,
		Cookie: `CF_Authorization=${token}`,
	};
}

function loginClaims(cloud: Cloud, email: string): JWTPayload {
	const now = nowSeconds();
	return {
		aud: [SYNC_AUD],
		iss: cloud.accessUrl,
		email: email,
		type: "app",
		sub: "5c3b8a3e-0d7d-4b1e-9a51-0b7f0c1e2d3f",
		country: "ID",
		iat: now,
		nbf: now,
		exp: now + 3600,
	};
}

export function signToken(
	key: SigningKey,
	claims: JWTPayload,
): Promise<string> {
	return new SignJWT(claims)
		.setProtectedHeader({ alg: "RS256", kid: key.kid, typ: "JWT" })
		.sign(key.privateKey);
}

export function firstKey(cloud: Cloud): SigningKey {
	const key = cloud.published[0];
	if (key === undefined) {
		throw new Error("the stand-in for Access publishes no key");
	}
	return key;
}

export function connectorToken(cloud: Cloud): Promise<string> {
	return signToken(firstKey(cloud), connectorClaims(cloud, OWNER_EMAIL));
}

function readBody(request: http.IncomingMessage): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks)));
		request.on("error", reject);
	});
}

function itemsOf(body: Buffer): unknown[] | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body.toString("utf8"));
	} catch {
		return null;
	}
	if (!isJsonObject(parsed) || !Array.isArray(parsed.entries)) {
		return null;
	}
	return parsed.entries;
}

function headerValue(request: http.IncomingMessage, name: string): string {
	const value = request.headers[name];
	if (typeof value === "string") {
		return value;
	}
	return "";
}

function answerKeyFetch(cloud: Cloud, response: http.ServerResponse): void {
	cloud.keyFetches += 1;
	if (cloud.keysStatus !== 200) {
		response.writeHead(cloud.keysStatus);
		response.end();
		return;
	}
	const keys = cloud.published.map((key) => key.jwk);
	response.writeHead(200, { "Content-Type": "application/json" });
	response.end(JSON.stringify({ keys: keys }));
}

function accessRefusal(
	cloud: Cloud,
	request: http.IncomingMessage,
): number | null {
	const told = cloud.accessAnswer;
	if (told !== null && (told.first === null || told.answered < told.first)) {
		told.answered += 1;
		return told.status;
	}
	const id = headerValue(request, "cf-access-client-id");
	const secret = headerValue(request, "cf-access-client-secret");
	if (id !== SYNC_CLIENT_ID || secret !== SYNC_CLIENT_SECRET) {
		return 403;
	}
	return null;
}

type Withheld = { kept: Buffer; at: Map<number, string>; total: number };

function entryIdOf(item: unknown): string | null {
	if (isJsonObject(item) && isJsonObject(item.entry)) {
		if (typeof item.entry.id === "string") {
			return item.entry.id;
		}
	}
	return null;
}

function withholdRefused(
	cloud: Cloud,
	logged: SiteRequest,
	body: Buffer,
): Withheld | null {
	const refusal = cloud.pushRefusal;
	if (
		refusal === null ||
		logged.method !== "POST" ||
		logged.path !== PUSH_PATH
	) {
		return null;
	}
	const items = itemsOf(body);
	if (items === null) {
		return null;
	}
	const kept: unknown[] = [];
	const at = new Map<number, string>();
	items.forEach((item, index) => {
		const id = entryIdOf(item);
		if (id !== null && refusal.ids.includes(id)) {
			at.set(index, id);
		} else {
			kept.push(item);
		}
	});
	if (at.size === 0) {
		return null;
	}
	const text = JSON.stringify({ entries: kept });
	return { kept: Buffer.from(text), at: at, total: items.length };
}

function withRefusals(
	refusal: PushRefusal,
	withheld: Withheld,
	answerBody: Buffer,
): Buffer {
	let parsed: unknown = null;
	try {
		parsed = JSON.parse(answerBody.toString("utf8"));
	} catch {
		return answerBody;
	}
	if (!isJsonObject(parsed) || !Array.isArray(parsed.results)) {
		return answerBody;
	}
	const results: unknown[] = [];
	let next = 0;
	for (let index = 0; index < withheld.total; index++) {
		const id = withheld.at.get(index);
		if (id === undefined) {
			results.push(parsed.results[next]);
			next += 1;
		} else {
			results.push({
				id: id,
				outcome: "refused",
				problems: [refusal.problem],
			});
		}
	}
	return Buffer.from(JSON.stringify({ results: results }));
}

async function answerFrontDoor(
	cloud: Cloud,
	request: http.IncomingMessage,
	response: http.ServerResponse,
): Promise<void> {
	const body = await readBody(request);
	const logged: SiteRequest = {
		method: request.method || "",
		path: request.url || "",
		bytes: body.length,
		items: itemsOf(body),
		status: null,
		answeredBy: null,
	};
	cloud.requests.push(logged);

	const refusal = accessRefusal(cloud, request);
	if (refusal !== null) {
		logged.status = refusal;
		logged.answeredBy = "access";
		response.writeHead(refusal, { "Content-Type": "text/plain" });
		response.end("refused by the stand-in for Access");
		return;
	}
	if (cloud.workerUrl === null) {
		throw new Error("a request reached the stand-in before the Worker started");
	}

	const token = await signToken(firstKey(cloud), syncClaims(cloud));
	const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": token };
	const type = headerValue(request, "content-type");
	if (type !== "") {
		headers["Content-Type"] = type;
	}
	const init: RequestInit = { method: logged.method, headers: headers };
	const withheld = withholdRefused(cloud, logged, body);
	if (logged.method !== "GET" && logged.method !== "HEAD") {
		if (withheld === null) {
			init.body = Uint8Array.from(body);
		} else {
			init.body = Uint8Array.from(withheld.kept);
		}
	}
	const answer = await fetch(cloud.workerUrl + logged.path, init);
	let answerBody: Buffer = Buffer.from(await answer.arrayBuffer());
	if (
		withheld !== null &&
		cloud.pushRefusal !== null &&
		answer.status === 200
	) {
		answerBody = withRefusals(cloud.pushRefusal, withheld, answerBody);
	}
	logged.status = answer.status;
	logged.answeredBy = "worker";
	response.writeHead(answer.status, {
		"Content-Type": answer.headers.get("content-type") || "text/plain",
	});
	response.end(answerBody);
}

async function answerGithub(
	cloud: Cloud,
	request: http.IncomingMessage,
	response: http.ServerResponse,
): Promise<void> {
	const body = await readBody(request);
	cloud.githubRequests.push({
		method: request.method || "",
		path: request.url || "",
		headers: request.headers,
		body: body.toString("utf8"),
	});
	if (cloud.githubStatus === 204) {
		response.writeHead(204);
		response.end();
		return;
	}
	response.writeHead(cloud.githubStatus, {
		"Content-Type": "application/json",
	});
	response.end(
		JSON.stringify({
			message: "Bad credentials",
			documentation_url: "https://docs.github.com/rest",
			status: String(cloud.githubStatus),
		}),
	);
}

function sseEvent(name: string, data: unknown): string {
	return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

function writeTurn(response: http.ServerResponse, turn: AnthropicTurn): void {
	response.write(
		sseEvent("message_start", {
			type: "message_start",
			message: {
				id: "msg_standin",
				type: "message",
				role: "assistant",
				content: [],
				model: "claude-sonnet-5-5",
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 25, output_tokens: 1 },
			},
		}),
	);
	for (const [index, block] of turn.blocks.entries()) {
		if (block.type === "text") {
			response.write(
				sseEvent("content_block_start", {
					type: "content_block_start",
					index: index,
					content_block: { type: "text", text: "" },
				}),
			);
			response.write(
				sseEvent("content_block_delta", {
					type: "content_block_delta",
					index: index,
					delta: { type: "text_delta", text: block.text },
				}),
			);
		} else {
			response.write(
				sseEvent("content_block_start", {
					type: "content_block_start",
					index: index,
					content_block: {
						type: "server_tool_use",
						id: `srvtoolu_standin${index}`,
						name: block.name,
						input: {},
					},
				}),
			);
		}
		response.write(
			sseEvent("content_block_stop", {
				type: "content_block_stop",
				index: index,
			}),
		);
	}
	response.write(
		sseEvent("message_delta", {
			type: "message_delta",
			delta: { stop_reason: turn.stopReason, stop_sequence: null },
			usage: { output_tokens: 15 },
		}),
	);
	response.write(sseEvent("message_stop", { type: "message_stop" }));
	response.end();
}

async function answerAnthropic(
	cloud: Cloud,
	request: http.IncomingMessage,
	response: http.ServerResponse,
): Promise<void> {
	const text = (await readBody(request)).toString("utf8");
	let body: unknown = null;
	try {
		body = JSON.parse(text);
	} catch {
		// A non-JSON body stays null
	}
	cloud.anthropicRequests.push({
		method: request.method || "",
		path: request.url || "",
		headers: request.headers,
		body: body,
	});
	const answer = cloud.anthropicAnswer;
	if (answer.kind === "error") {
		response.writeHead(answer.status, { "Content-Type": "application/json" });
		const error: Record<string, unknown> = {
			type: answer.type,
			message: answer.message,
		};
		if (answer.code !== undefined) {
			error.details = { error_code: answer.code };
		}
		response.end(
			JSON.stringify({
				type: "error",
				error: error,
				request_id: "req_standin",
			}),
		);
		return;
	}
	response.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
	});
	if (answer.kind === "turns") {
		const turn =
			answer.turns[
				Math.min(cloud.anthropicRequests.length, answer.turns.length) - 1
			];
		if (turn === undefined) {
			throw new Error("the stand-in has no turn to answer with");
		}
		writeTurn(response, turn);
		return;
	}
	response.write(
		sseEvent("message_start", {
			type: "message_start",
			message: {
				id: "msg_standin",
				type: "message",
				role: "assistant",
				content: [],
				model: "claude-sonnet-5-5",
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 25, output_tokens: 1 },
			},
		}),
	);
	response.write(
		sseEvent("content_block_start", {
			type: "content_block_start",
			index: 0,
			content_block: { type: "text", text: "" },
		}),
	);
	response.write(sseEvent("ping", { type: "ping" }));
	for (const [index, piece] of answer.pieces.entries()) {
		if (answer.gate?.atPiece === index) {
			answer.gate.markReached();
			await answer.gate.released;
		}
		response.write(
			sseEvent("content_block_delta", {
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: piece },
			}),
		);
	}
	if (answer.gate?.atPiece === answer.pieces.length) {
		answer.gate.markReached();
		await answer.gate.released;
	}
	if (answer.kind === "cut") {
		response.write(
			sseEvent("error", {
				type: "error",
				error: { type: "overloaded_error", message: "Overloaded" },
			}),
		);
		response.end();
		return;
	}
	response.write(
		sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
	);
	response.write(
		sseEvent("message_delta", {
			type: "message_delta",
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 15 },
		}),
	);
	response.write(sseEvent("message_stop", { type: "message_stop" }));
	response.end();
}

function portOf(server: http.Server): number {
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("the stand-in listens on no TCP port");
	}
	return address.port;
}

// RSA is slow: make once
let firstPublishedKey: Promise<SigningKey> | null = null;

export async function startCloud(): Promise<{
	cloud: Cloud;
	server: http.Server;
}> {
	if (firstPublishedKey === null) {
		firstPublishedKey = makeSigningKey("access-key-1");
	}
	const cloud: Cloud = {
		accessUrl: "", // set once the server listens
		published: [await firstPublishedKey],
		keyFetches: 0,
		keysStatus: 200,
		accessAnswer: null,
		requests: [],
		cooldownSeconds: null,
		siteOrigin: null,
		assetsDir: null,
		migrationsDir: null,
		environment: null, // e.g. "staging", else null
		apiRequests: [],
		apiStatus: null,
		githubStatus: 204,
		githubRequests: [],
		anthropicKey: `sk-ant-test-${crypto.randomBytes(12).toString("hex")}`,
		anthropicAnswer: {
			kind: "text",
			pieces: ["The stand-in's reply."],
			gate: null,
		},
		anthropicRequests: [],
		push: createPushService(),
		pushRefusal: null,
		tempDirs: [],
		starting: null,
		harness: null,
		launch: null,
		close: null,
		workerUrl: null,
		db: null,
	};
	const server = http.createServer((request, response) => {
		if (request.url === "/cdn-cgi/access/certs") {
			answerKeyFetch(cloud, response);
			return;
		}
		if ((request.url || "").startsWith(API_PREFIX)) {
			answerD1Api(cloud, request, response).catch((error: unknown) => {
				console.error("the stand-in for Cloudflare's API failed:", error);
				if (!response.headersSent) {
					response.writeHead(500);
				}
				response.end();
			});
			return;
		}
		if ((request.url || "").startsWith(ANTHROPIC_API_PREFIX)) {
			answerAnthropic(cloud, request, response).catch((error: unknown) => {
				console.error("the stand-in for Anthropic's API failed:", error);
				if (!response.headersSent) {
					response.writeHead(500);
				}
				response.end();
			});
			return;
		}
		if ((request.url || "").startsWith(GITHUB_API_PREFIX)) {
			answerGithub(cloud, request, response).catch((error: unknown) => {
				console.error("the stand-in for GitHub's API failed:", error);
				if (!response.headersSent) {
					response.writeHead(500);
				}
				response.end();
			});
			return;
		}
		if ((request.url || "").startsWith(PUSH_PREFIX)) {
			cloud.push.handle(request, response).catch((error: unknown) => {
				console.error("the stand-in for the push services failed:", error);
				if (!response.headersSent) {
					response.writeHead(500);
				}
				response.end();
			});
			return;
		}
		answerFrontDoor(cloud, request, response).catch((error: unknown) => {
			console.error("the stand-in for Access failed to forward:", error);
			if (!response.headersSent) {
				response.writeHead(502);
			}
			response.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	cloud.accessUrl = `http://127.0.0.1:${portOf(server)}`;
	return { cloud: cloud, server: server };
}

export async function startWorker(cloud: Cloud): Promise<void> {
	if (cloud.starting === null) {
		cloud.starting = launchWorker(cloud);
	}
	await cloud.starting;
}

async function launchWorker(cloud: Cloud): Promise<void> {
	const vars: Record<string, string> = {
		ACCESS_TEAM_DOMAIN: cloud.accessUrl,
		SYNC_AUD: SYNC_AUD,
		OWNER_AUD: OWNER_AUD,
		GITHUB_API: cloud.accessUrl,
		ANTHROPIC_API: cloud.accessUrl,
		PUSH_SERVICE_ORIGIN: cloud.accessUrl,
	};
	if (cloud.cooldownSeconds !== null) {
		vars.JWKS_COOLDOWN_SECONDS = cloud.cooldownSeconds;
	}
	if (cloud.siteOrigin !== null) {
		vars.SITE_ORIGIN = cloud.siteOrigin;
	}
	if (cloud.launch !== null) {
		const launched = await cloud.launch({ ...vars, ...workerSecrets(cloud) });
		cloud.close = launched.close;
		cloud.workerUrl = launched.url;
		cloud.db = launched.db;
		return;
	}
	const { createTestHarness } = await import("wrangler");
	const harness = createTestHarness({
		root: ROOT,
		workers: [
			{
				configPath: workerConfig(cloud),
				vars: vars,
				secrets: workerSecrets(cloud),
			},
		],
	});
	cloud.harness = harness;
	cloud.close = () => harness.close();
	const listening = await harness.listen();
	cloud.workerUrl = listening.url.origin;
	// Untyped: Workers types not loaded
	const worker = harness.getWorker();
	await worker.applyD1Migrations("DB");
	const env = await worker.getEnv();
	const db: D1 = env.DB;
	cloud.db = db;
}

export async function stopCloud(
	cloud: Cloud,
	server: http.Server,
): Promise<void> {
	if (cloud.starting !== null) {
		await cloud.starting.catch(() => {});
	}
	if (cloud.close !== null) {
		await cloud.close();
	}
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	for (const dir of cloud.tempDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function cloudTempDir(cloud: Cloud, prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	cloud.tempDirs.push(dir);
	return dir;
}

// Dropping comment lines leaves JSON
function wranglerConfig(): JsonObject {
	const text = fs.readFileSync(path.join(ROOT, "wrangler.jsonc"), "utf8");
	const json = text
		.split("\n")
		.filter((line) => !line.trim().startsWith("//"))
		.join("\n");
	const config: unknown = JSON.parse(json);
	if (!isJsonObject(config)) {
		throw new Error("wrangler.jsonc is not a JSON object");
	}
	return config;
}

function workerConfig(cloud: Cloud): string {
	const config = effectiveConfig(cloud);
	if (!Array.isArray(config.d1_databases)) {
		throw new Error("wrangler.jsonc has no d1_databases list");
	}
	delete config.$schema;
	config.main = path.join(ROOT, String(config.main));
	let assets = cloud.assetsDir;
	if (assets === null) {
		assets = cloudTempDir(cloud, "liminal-assets-");
	}
	config.assets = Object.assign({}, config.assets, { directory: assets });
	for (const database of config.d1_databases) {
		if (isJsonObject(database) && typeof database.migrations_dir === "string") {
			database.migrations_dir = path.join(ROOT, database.migrations_dir);
			if (cloud.migrationsDir !== null) {
				database.migrations_dir = cloud.migrationsDir;
			}
		}
	}
	const file = path.join(
		cloudTempDir(cloud, "liminal-config-"),
		"wrangler.json",
	);
	fs.writeFileSync(file, JSON.stringify(config, null, "\t"));
	return file;
}

function effectiveConfig(cloud: Cloud): JsonObject {
	const config = wranglerConfig();
	const environments = config.env;
	delete config.env;
	if (cloud.environment === null) {
		return config;
	}
	if (
		!isJsonObject(environments) ||
		!isJsonObject(environments[cloud.environment])
	) {
		throw new Error(`wrangler.jsonc has no env.${cloud.environment}`);
	}
	return Object.assign(config, environments[cloud.environment]);
}

function workerSecrets(cloud: Cloud): Record<string, string> {
	const secrets: Record<string, string> = {
		MCP_AUD: MCP_AUD,
		SYNC_CLIENT_ID: SYNC_CLIENT_ID,
		OWNER_EMAIL: OWNER_EMAIL,
		GITHUB_DISPATCH_TOKEN: GITHUB_DISPATCH_TOKEN,
		VAPID_PUBLIC_KEY: VAPID_PUBLIC_KEY,
		VAPID_PRIVATE_KEY: VAPID_PRIVATE_KEY,
	};
	if (cloud.anthropicKey !== null) {
		secrets.ANTHROPIC_API_KEY = cloud.anthropicKey;
	}
	if (cloud.environment === null) {
		return secrets;
	}
	const declared = effectiveConfig(cloud).secrets;
	let required: unknown[] = [];
	if (isJsonObject(declared) && Array.isArray(declared.required)) {
		required = declared.required;
	}
	for (const name of Object.keys(secrets)) {
		if (!required.includes(name)) {
			delete secrets[name];
		}
	}
	return secrets;
}

function databaseOf(cloud: Cloud): D1 {
	if (cloud.db === null) {
		throw new Error("the Worker hasn't started, so there is no database yet");
	}
	return cloud.db;
}

export async function sendToWorker(
	cloud: Cloud,
	method: string,
	requestPath: string,
	headers: Record<string, string>,
	body: string | ReadableStream<Uint8Array> | null,
): Promise<Answer> {
	await startWorker(cloud);
	if (cloud.workerUrl === null) {
		throw new Error("the Worker has no URL");
	}
	// DOM types lack `duplex`
	const init: RequestInit & { duplex?: "half" } = {
		method: method,
		headers: headers,
	};
	if (body !== null) {
		init.body = body;
	}
	if (body instanceof ReadableStream) {
		init.duplex = "half";
	}
	const answer = await fetch(cloud.workerUrl + requestPath, init);
	return {
		status: answer.status,
		body: await answer.text(),
		allow: answer.headers.get("allow"),
		contentTypeOptions: answer.headers.get("x-content-type-options"),
	};
}

export function requestLogs(cloud: Cloud): RequestLog[] {
	if (cloud.harness === null) {
		return [];
	}
	const lines: RequestLog[] = [];
	for (const log of cloud.harness.getLogs()) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(log.message);
		} catch {
			continue;
		}
		if (
			isJsonObject(parsed) &&
			typeof parsed.status === "number" &&
			typeof parsed.path === "string"
		) {
			const line: RequestLog = {
				method: String(parsed.method),
				path: parsed.path,
				status: parsed.status,
				queries: Number(parsed.queries),
				rowsRead: Number(parsed.rowsRead),
				rowsWritten: Number(parsed.rowsWritten),
			};
			if (typeof parsed.reason === "string") {
				line.reason = parsed.reason;
			}
			lines.push(line);
		}
	}
	return lines;
}

const API_PREFIX = "/client/v4/";

const CLOUDFLARE_TEST_TOKEN = `cf-test-${crypto.randomBytes(8).toString("hex")}`;

type ApiRequest = { path: string; sql: string | null; status: number };

const CLOUDFLARE_TEST_ACCOUNT_ID = crypto.randomBytes(16).toString("hex");
const D1_TEST_DATABASE_ID = crypto.randomUUID();

const D1_QUERY_PATH = `${API_PREFIX}accounts/${CLOUDFLARE_TEST_ACCOUNT_ID}/d1/database/${D1_TEST_DATABASE_ID}/query`;

function sendApi(
	response: http.ServerResponse,
	status: number,
	body: JsonObject,
): void {
	response.writeHead(status, { "Content-Type": "application/json" });
	response.end(JSON.stringify(body));
}

async function answerD1Api(
	cloud: Cloud,
	request: http.IncomingMessage,
	response: http.ServerResponse,
): Promise<void> {
	const body = await readBody(request);
	const logged: ApiRequest = { path: request.url || "", sql: null, status: 0 };
	cloud.apiRequests.push(logged);
	if (cloud.apiStatus !== null) {
		logged.status = cloud.apiStatus;
		sendApi(response, cloud.apiStatus, {
			success: false,
			errors: [
				{ code: 10000, message: `the stand-in answers ${cloud.apiStatus}` },
			],
			messages: [],
			result: null,
		});
		return;
	}
	if (
		headerValue(request, "authorization") !== `Bearer ${CLOUDFLARE_TEST_TOKEN}`
	) {
		logged.status = 403;
		sendApi(response, 403, {
			success: false,
			errors: [{ code: 10000, message: "Authentication error" }],
			messages: [],
			result: null,
		});
		return;
	}
	if (request.method !== "POST" || logged.path !== D1_QUERY_PATH) {
		logged.status = 404;
		sendApi(response, 404, {
			success: false,
			errors: [{ code: 7003, message: "No route for that URI" }],
			messages: [],
			result: null,
		});
		return;
	}
	const parsed: unknown = JSON.parse(body.toString("utf8"));
	if (!isJsonObject(parsed) || typeof parsed.sql !== "string") {
		logged.status = 400;
		sendApi(response, 400, {
			success: false,
			errors: [{ code: 7400, message: "the body holds no sql" }],
			messages: [],
			result: null,
		});
		return;
	}
	logged.sql = parsed.sql;
	let params: unknown[] = [];
	if (Array.isArray(parsed.params)) {
		params = parsed.params;
	}
	await startWorker(cloud);
	try {
		const result = await databaseOf(cloud)
			.prepare(parsed.sql)
			.bind(...params)
			.all();
		logged.status = 200;
		sendApi(response, 200, {
			success: true,
			errors: [],
			messages: [],
			result: [{ results: result.results, success: true, meta: result.meta }],
		});
	} catch (error) {
		logged.status = 400;
		sendApi(response, 400, {
			success: false,
			errors: [{ code: 7500, message: String(error) }],
			messages: [],
			result: null,
		});
	}
}

export function syncEnv(cloud: Cloud): Record<string, string> {
	return {
		ACCESS_SYNC_ID: SYNC_CLIENT_ID,
		ACCESS_SYNC_SECRET: SYNC_CLIENT_SECRET,
		LIMINAL_URL: `${cloud.accessUrl}/liminal-space`,
		LIMINAL_ALLOW_LOCAL: URL.parse(cloud.accessUrl)?.host ?? "",
		CLOUDFLARE_API_BASE: `${cloud.accessUrl}${API_PREFIX}`,
		CLOUDFLARE_API_TOKEN: CLOUDFLARE_TEST_TOKEN,
		CLOUDFLARE_ACCOUNT_ID: CLOUDFLARE_TEST_ACCOUNT_ID,
		D1_DATABASE_ID: D1_TEST_DATABASE_ID,
		SYNC_RETRY_SECOND_MS: "1",
	};
}

export async function pushEntries(cloud: Cloud, digests: string) {
	for (const request of requestsOf(changedEntries(digests, null))) {
		const answer = await fetch(cloud.accessUrl + PUSH_PATH, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"CF-Access-Client-Id": SYNC_CLIENT_ID,
				"CF-Access-Client-Secret": SYNC_CLIENT_SECRET,
			},
			body: JSON.stringify({ entries: request.map((one) => one.item) }),
		});
		const text = await answer.text();
		if (answer.status !== 200 || text.includes('"refused"')) {
			throw new Error(`the site refused entries: ${answer.status} ${text}`);
		}
	}
}
