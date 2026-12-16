import { execFile } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";
import { isJsonObject } from "../../shared/narrow.ts";
import { MAX_STUDY_BYTES } from "../../shared/study-protocol.ts";
import { closeServers, serve } from "./local-server.ts";

const SCRIPT = new URL("../../scripts/deploy/sync.ts", import.meta.url);
const run = promisify(execFile);
const SECRET = "test-secret-value-9f3a";
const WORK = mkdtempSync(join(tmpdir(), "liminal-unit-sync-study-"));
const DATABASE_ENV = {
	CLOUDFLARE_API_TOKEN: "api-token-1",
	CLOUDFLARE_ACCOUNT_ID: "account-1",
	D1_DATABASE_ID: "database-1",
};

afterAll(async () => {
	await closeServers();
	rmSync(WORK, { recursive: true, force: true });
});

type Result = { code: number; stdout: string; stderr: string };

async function sync(
	dir: string,
	args: string[],
	env: Record<string, string> = {},
): Promise<Result> {
	try {
		const done = await run(process.execPath, [SCRIPT.pathname, ...args], {
			cwd: dir,
			env: {
				...process.env,
				ACCESS_SYNC_ID: "test-id",
				ACCESS_SYNC_SECRET: SECRET,
				SYNC_RETRY_SECOND_MS: "1",
				...env,
			},
			timeout: 60_000,
		});
		return { code: 0, stdout: done.stdout, stderr: done.stderr };
	} catch (error) {
		const failed = error as { code: number; stdout: string; stderr: string };
		return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
	}
}

function folderFor(): string {
	return mkdtempSync(join(WORK, "run-"));
}

function study(id: string, meaning = "apple") {
	return {
		id: id,
		title: [
			{
				text: "苹果",
				syllables: ["píng", "guǒ"],
				meaning: meaning,
				meaningFrom: "dictionary",
				name: false,
				inDictionary: true,
				pinyinChecked: true,
			},
		],
		description: [],
	};
}

const linesOf = (studies: unknown[]) =>
	studies.map((one) => `${JSON.stringify(one)}\n`).join("");

type Sent = { id: string; secret: string; study: { id: string } };

async function studySite(refuse: string[] = [], delayMs = 0) {
	const sent: Sent[] = [];
	let inFlight = 0;
	const stats = { peakInFlight: 0, firstRequestAt: 0, lastResponseAt: 0 };
	const url = await serve((incoming, out) => {
		const chunks: Buffer[] = [];
		incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
		incoming.on("end", () => {
			if (stats.firstRequestAt === 0) {
				stats.firstRequestAt = performance.now();
			}
			inFlight += 1;
			if (inFlight > stats.peakInFlight) {
				stats.peakInFlight = inFlight;
			}
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			sent.push({
				id: String(incoming.headers["cf-access-client-id"]),
				secret: String(incoming.headers["cf-access-client-secret"]),
				study: body.study,
			});
			const respond = () => {
				inFlight -= 1;
				stats.lastResponseAt = performance.now();
				out.writeHead(200, { "content-type": "application/json" });
				if (refuse.includes(body.study.id)) {
					out.end(
						JSON.stringify({
							id: body.study.id,
							outcome: "refused",
							problems: [
								"the pieces of title do not join into the entry's title",
							],
						}),
					);
					return;
				}
				out.end(JSON.stringify({ id: body.study.id, outcome: "stored" }));
			};
			if (delayMs > 0) {
				setTimeout(respond, delayMs);
			} else {
				respond();
			}
		});
	});
	return { url: url, sent: sent, stats: stats };
}

test("push-study sends only the studies that changed since the last pull-study", async () => {
	const dir = folderFor();
	const [a, b, c] = ["url:a", "url:b", "url:c"].map((id) => study(id));
	const file = join(dir, "study.jsonl");
	writeFileSync(file, linesOf([a, b, c]));
	writeFileSync(join(dir, "study.pulled.jsonl"), linesOf([a, b]));
	const site = await studySite();

	const first = await sync(dir, ["push-study", file], {
		LIMINAL_URL: site.url,
	});
	expect(first.code).toBe(0);
	expect(site.sent.map((one) => one.study.id)).toEqual(["url:c"]);
	expect(site.sent[0]?.id).toBe("test-id");
	expect(site.sent[0]?.secret).toBe(SECRET);
	expect(readFileSync(join(dir, "study.pulled.jsonl"), "utf8")).toBe(
		linesOf([a, b, c]),
	);

	writeFileSync(file, linesOf([a, study("url:b", "pear"), c]));
	const second = await sync(dir, ["push-study", file], {
		LIMINAL_URL: site.url,
	});
	expect(second.code).toBe(0);
	expect(site.sent.map((one) => one.study.id)).toEqual(["url:c", "url:b"]);
});

test("a refused study is reported with its problems, and the other studies are still sent", async () => {
	const dir = folderFor();
	const all = ["url:a", "url:b", "url:c"].map((id) => study(id));
	const file = join(dir, "study.jsonl");
	writeFileSync(file, linesOf(all));
	const site = await studySite(["url:b"]);

	const result = await sync(dir, ["push-study", file], {
		LIMINAL_URL: site.url,
	});
	expect(site.sent.map((one) => one.study.id).sort()).toEqual([
		"url:a",
		"url:b",
		"url:c",
	]);
	expect(result.code).toBe(1);
	expect(result.stdout).toBe(
		"stored url:a\n" +
			"refused url:b: the pieces of title do not join into the entry's title\n" +
			"stored url:c\n" +
			"stored 2, refused 1\n",
	);
	const next = await sync(dir, ["push-study", file], { LIMINAL_URL: site.url });
	expect(next.code).toBe(1);
	expect(site.sent).toHaveLength(6);
});

test("push-study uploads studies in bounded batches of at most 8, logs in input order, and beats sequential latency", async () => {
	const dir = folderFor();
	const all = Array.from({ length: 12 }, (_, k) =>
		study(`url:${String(k).padStart(2, "0")}`),
	);
	const file = join(dir, "study.jsonl");
	writeFileSync(file, linesOf(all));
	const delayMs = 80;
	const site = await studySite([], delayMs);

	const result = await sync(dir, ["push-study", file], {
		LIMINAL_URL: site.url,
	});
	const serverSpanMs = site.stats.lastResponseAt - site.stats.firstRequestAt;

	expect(result.code).toBe(0);
	expect(site.sent.map((one) => one.study.id).sort()).toEqual(
		all.map((one) => one.id),
	);
	expect(result.stdout).toBe(
		`${all.map((one) => `stored ${one.id}`).join("\n")}\nstored 12, refused 0\n`,
	);
	expect(readFileSync(join(dir, "study.pulled.jsonl"), "utf8")).toBe(
		linesOf(all),
	);
	expect(site.stats.peakInFlight).toBeGreaterThan(1);
	expect(site.stats.peakInFlight).toBeLessThanOrEqual(8);
	// Sequential 12 uploads * 80ms = 960ms; batched = 2 waves * 80ms
	expect(serverSpanMs).toBeLessThan(550);
});

test("push-study refuses an oversized study before sending while still uploading other studies", async () => {
	const dir = folderFor();
	const oversized = study("url:big", "x".repeat(MAX_STUDY_BYTES));
	const all = [study("url:first"), oversized, study("url:last")];
	const file = join(dir, "study.jsonl");
	writeFileSync(file, linesOf(all));
	const site = await studySite();

	const result = await sync(dir, ["push-study", file], {
		LIMINAL_URL: site.url,
	});
	expect(result.code).toBe(1);
	expect(site.sent.map((one) => one.study.id).sort()).toEqual([
		"url:first",
		"url:last",
	]);
	expect(result.stdout).toBe(
		"stored url:first\n" +
			`refused url:big: the study is larger than ${MAX_STUDY_BYTES} bytes\n` +
			"stored url:last\n" +
			"stored 2, refused 1\n",
	);
	expect(existsSync(join(dir, "study.pulled.jsonl"))).toBe(false);
});

async function studyDatabase(studies: { id: string }[]) {
	const asked: { authorization: string | undefined; sql: string }[] = [];
	const base = await serve((incoming, out) => {
		const chunks: Buffer[] = [];
		incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
		incoming.on("end", () => {
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			asked.push({
				authorization: incoming.headers.authorization,
				sql: body.sql,
			});
			const limit = Number(/LIMIT (\d+)/.exec(body.sql)?.[1]);
			const rows = studies
				.filter((one) => one.id > body.params[0])
				.sort((x, y) => (x.id < y.id ? -1 : 1))
				.slice(0, limit)
				.map((one) => ({ json: JSON.stringify(one) }));
			out.writeHead(200, { "content-type": "application/json" });
			out.end(JSON.stringify({ success: true, result: [{ results: rows }] }));
		});
	});
	return { base: base, asked: asked };
}

test("pull-study --database writes every stored study to the study file, one per line", async () => {
	const dir = folderFor();
	const stored = Array.from({ length: 205 }, (_, k) =>
		study(`url:${String(k).padStart(3, "0")}`),
	);
	const database = await studyDatabase(stored);
	const file = join(dir, "study.jsonl");
	writeFileSync(file, linesOf([study("url:old")]));

	const result = await sync(dir, ["pull-study", "--database", file], {
		...DATABASE_ENV,
		CLOUDFLARE_API_BASE: database.base,
	});
	expect(result.code).toBe(0);
	expect(readFileSync(file, "utf8")).toBe(linesOf(stored));
	expect(readFileSync(join(dir, "study.pulled.jsonl"), "utf8")).toBe(
		linesOf(stored),
	);
	expect(database.asked).toHaveLength(2);
	expect(
		database.asked.every((one) => one.authorization === "Bearer api-token-1"),
	).toBe(true);
});

test("pull-study without --database reads the public site's study files, so staging can show them", async () => {
	const dir = folderFor();
	const files: Record<string, unknown> = {
		"/study/words/0123456789abcdef.json": study("url:b"),
		"/study/words/fedcba9876543210.json": study("url:a"),
	};
	const index = {
		days: [
			{
				date: "2026-11-21",
				month: "2026-11",
				entries: [
					{
						id: "url:b",
						type: "news",
						study: "study/words/0123456789abcdef.json",
					},
					{ id: "arxiv:2611.00001", type: "paper" },
					{
						id: "url:a",
						type: "news",
						study: "study/words/fedcba9876543210.json",
					},
				],
			},
		],
		months: {},
	};
	const asked: string[] = [];
	const url = await serve((incoming, out) => {
		const path = String(incoming.url);
		asked.push(path);
		const body = path === "/data/index.json" ? index : files[path];
		if (!isJsonObject(body)) {
			out.writeHead(404);
			out.end();
			return;
		}
		out.end(JSON.stringify(body));
	});
	const file = join(dir, "study.jsonl");

	const result = await sync(dir, ["pull-study", file], { LIMINAL_URL: url });
	expect(result.code).toBe(0);
	expect(readFileSync(file, "utf8")).toBe(
		linesOf([study("url:a"), study("url:b")]),
	);
	expect(asked.sort()).toEqual([
		"/data/index.json",
		"/study/words/0123456789abcdef.json",
		"/study/words/fedcba9876543210.json",
	]);
});
