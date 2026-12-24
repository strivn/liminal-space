import { isHttpUrl } from "../../../shared/entry-checks.ts";
import { MAX_ID_LENGTH } from "../../../shared/owner-protocol.ts";
import { isRelayPdfUrl } from "../../../shared/pdf-relay.ts";
import { counter, countOne } from "../d1.ts";
import type { Env, RequestLog } from "../env.ts";
import { refuse, tryAgain } from "../respond.ts";

const MAX_REDIRECTS = 3;
const HOST_TIMEOUT_MS = 15_000;
const PDF_MAGIC = "%PDF-";
const PDF_TYPES = ["application/pdf", "application/octet-stream"];
const DEFAULT_FILENAME = "paper.pdf";
const EDGE_CACHE_SECONDS = 86_400;
const BYTE_RANGE = /^bytes=(\d{1,15})-(\d{0,15})$/;
const CONTENT_RANGE = /^bytes \d{1,15}-\d{1,15}\/(\d{1,15}|\*)$/;
const LENGTH = /^\d{1,15}$/;

function filenameOf(address: string): string {
	const last = new URL(address).pathname.split("/").at(-1) ?? "";
	const safe = last.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100);
	if (/\.pdf$/i.test(safe)) {
		return safe;
	}
	return DEFAULT_FILENAME;
}

function isRedirect(status: number): boolean {
	return [301, 302, 303, 307, 308].includes(status);
}

class NotAPdf extends Error {}

type Opened = { first: Uint8Array; reader: ReadableStreamDefaultReader };

async function openPdf(
	response: Response,
	fromFirstByte: boolean,
): Promise<Opened> {
	const type = response.headers.get("Content-Type")?.split(";")[0]?.trim();
	if (!response.ok || !PDF_TYPES.includes(type?.toLowerCase() ?? "")) {
		await response.body?.cancel();
		throw new NotAPdf(
			`the host answered ${response.status} ${type ?? "without a type"}`,
		);
	}
	if (response.body === null) {
		throw new NotAPdf("the host sent no body");
	}
	const reader = response.body.getReader();
	let first = new Uint8Array(0);
	if (!fromFirstByte) {
		return { first: first, reader: reader };
	}
	while (first.length < PDF_MAGIC.length) {
		// biome-ignore lint/performance/noAwaitInLoops: chunks arrive one after another
		const chunk = await reader.read();
		if (chunk.done) {
			break;
		}
		const joined = new Uint8Array(first.length + chunk.value.length);
		joined.set(first);
		joined.set(chunk.value, first.length);
		first = joined;
	}
	if (
		new TextDecoder().decode(first.slice(0, PDF_MAGIC.length)) !== PDF_MAGIC
	) {
		await reader.cancel();
		throw new NotAPdf("the body does not start like a PDF");
	}
	return { first: first, reader: reader };
}

function replay({ first, reader }: Opened): ReadableStream<Uint8Array> {
	let sent = false;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (!sent) {
				sent = true;
				controller.enqueue(first);
				return;
			}
			const next = await reader.read();
			if (next.done) {
				controller.close();
			} else {
				controller.enqueue(next.value);
			}
		},
		cancel: (reason) => reader.cancel(reason),
	});
}

async function fetchPublishedPdf(
	stored: string,
	range: string | null,
): Promise<Response> {
	const headers: Record<string, string> = { Accept: "application/pdf" };
	if (range !== null) {
		headers.Range = range;
	}
	let address = stored;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		const timeout = AbortSignal.timeout(HOST_TIMEOUT_MS);
		// biome-ignore lint/performance/noAwaitInLoops: each hop's address comes from the answer before it
		const response = await fetch(address, {
			redirect: "manual",
			signal: timeout,
			headers: headers,
			cf: { cacheEverything: true, cacheTtl: EDGE_CACHE_SECONDS },
		});
		if (!isRedirect(response.status)) {
			return response;
		}
		await response.body?.cancel();
		const next = URL.parse(response.headers.get("Location") ?? "", address);
		if (next === null || !isRelayPdfUrl(next.href)) {
			throw new NotAPdf("the host redirected off the relay list");
		}
		address = next.href;
	}
	throw new NotAPdf("the host redirected too often");
}

export async function answerOwnerPdf(
	request: Request,
	env: Env,
	_ctx: ExecutionContext,
	log: RequestLog,
): Promise<Response> {
	const id = new URL(request.url).searchParams.get("id");
	if (id === null || id === "" || id.length > MAX_ID_LENGTH) {
		return refuse(log, 400, "bad request", "the request names no paper id");
	}
	let stored: unknown;
	let page: unknown;
	try {
		const answer = await countOne(
			env.DB.prepare(
				"SELECT json_extract(json, '$.camera_ready_pdf') AS pdf, json_extract(json, '$.camera_ready.url') AS page FROM entries WHERE id = ?",
			)
				.bind(id)
				.all(),
			counter(log),
		);
		stored = answer.results[0]?.pdf;
		page = answer.results[0]?.page;
	} catch (error) {
		return tryAgain(log, "pdf lookup failed", error);
	}
	if (typeof stored !== "string") {
		return refuse(log, 404, "not found", "the paper has no published PDF");
	}
	if (!isRelayPdfUrl(stored)) {
		return refuse(
			log,
			403,
			"forbidden",
			"the stored PDF is not on a relay host",
		);
	}
	const asked = BYTE_RANGE.exec(request.headers.get("Range") ?? "");
	try {
		const host = await fetchPublishedPdf(stored, asked?.[0] ?? null);
		const isPart = host.status === 206;
		const opened = await openPdf(host, !isPart || asked?.[1] === "0");
		const headers: Record<string, string> = {
			"Content-Type": "application/pdf",
			"Content-Disposition": `inline; filename="${filenameOf(stored)}"`,
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "private, max-age=86400",
		};
		const length = host.headers.get("Content-Length") ?? "";
		if (LENGTH.test(length)) {
			headers["Content-Length"] = length;
		}
		if (host.headers.get("Accept-Ranges") === "bytes") {
			headers["Accept-Ranges"] = "bytes";
		}
		const range = host.headers.get("Content-Range") ?? "";
		if (isPart) {
			if (!CONTENT_RANGE.test(range)) {
				await opened.reader.cancel();
				throw new NotAPdf("the host sent a part without its range");
			}
			headers["Content-Range"] = range;
		}
		let body = replay(opened);
		if (headers["Content-Length"] !== undefined) {
			const sized = new FixedLengthStream(Number(headers["Content-Length"]));
			body.pipeTo(sized.writable).catch(() => {});
			body = sized.readable;
		}
		return new Response(body, {
			status: isPart ? 206 : 200,
			headers: headers,
		});
	} catch (error) {
		let reason = "the host could not be reached";
		if (error instanceof NotAPdf) {
			reason = error.message;
		}
		// A viewer's part can't redirect
		if (asked !== null) {
			return refuse(log, 502, "bad gateway", reason);
		}
		// Only addresses the paper stores
		return refuse(log, 302, "", reason, {
			Location: isHttpUrl(page) ? page : stored,
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		});
	}
}
