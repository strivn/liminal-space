import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	test,
	vi,
} from "vitest";
import {
	type Access,
	loadWorker,
	migratedDatabase,
	ownerRequest,
	SITE_ORIGIN,
	startAccess,
	workerEnv,
} from "../fixtures/worker-in-node.ts";

const PDF_ROUTE = "/liminal-space/api/owner/pdf";
const PMLR_PDF =
	"https://raw.githubusercontent.com/mlresearch/v202/main/assets/foo23a/foo23a.pdf";
const FRONTIERS_PDF = "https://www.frontiersin.org/articles/10.3389/x/pdf";
const PDF_BYTES = Buffer.from(`%PDF-1.7\n${"body ".repeat(2000)}%%EOF\n`);

const realFetch = globalThis.fetch;

type Upstream = (
	url: string,
	init?: RequestInit,
) => Response | Promise<Response>;

let access: Access;
let worker: Awaited<ReturnType<typeof loadWorker>>;
let db: DatabaseSync;
let env: ReturnType<typeof workerEnv>;
let asked: string[];
let upstream: Upstream;

beforeAll(async () => {
	access = await startAccess();
	worker = await loadWorker();
});

afterAll(async () => {
	await access.close();
});

beforeEach(() => {
	db = migratedDatabase();
	env = workerEnv(access, db);
	asked = [];
	upstream = () => new Response("not stubbed", { status: 500 });
	vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		if (url.startsWith(access.origin)) {
			return realFetch(input, init);
		}
		asked.push(url);
		return Promise.resolve(upstream(url, init));
	});
	vi.spyOn(console, "log").mockImplementation(() => {});
	// Node lacks the Workers stream
	vi.stubGlobal(
		"FixedLengthStream",
		class extends TransformStream {
			constructor(_length: number) {
				super();
			}
		},
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

let seq = 0;
function storePaper(id: string, extra: Record<string, unknown>) {
	seq += 1;
	const entry = { id: id, type: "paper", title: "A paper", ...extra };
	db.prepare(
		"INSERT INTO entries (id, date, seq, json, updated) VALUES (?, ?, ?, ?, ?)",
	).run(id, "2026-12-01", seq, JSON.stringify(entry), "2026-12-01");
}

function pdfAnswer(
	bytes: Buffer = PDF_BYTES,
	headers: Record<string, string> = {},
) {
	return new Response(new Uint8Array(bytes), {
		status: 200,
		headers: {
			"content-type": "application/octet-stream",
			"content-disposition": "attachment",
			...headers,
		},
	});
}

async function getPdf(
	query: string,
	as: { email: string | null } | null,
	headers: Record<string, string> = {},
) {
	const request = await ownerRequest(access, `${PDF_ROUTE}${query}`, {
		method: "GET",
		email: as === null ? null : as.email,
	});
	for (const [name, value] of Object.entries(headers)) {
		request.headers.set(name, value);
	}
	return worker.fetch(request, env);
}

function rangeAsked(init?: RequestInit): string | null {
	return new Headers(init?.headers).get("Range");
}

const OWNER = { email: "owner@example.com" };

function tableCounts(): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const table of ["entries", "read_state", "tags", "threads"]) {
		counts[table] = Number(
			db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n,
		);
	}
	return counts;
}

test("the owner's PDF route streams a stored published PDF from a relay host, labelled to show in the page", async () => {
	storePaper("doi:10.1/a", { camera_ready_pdf: PMLR_PDF });
	upstream = () => pdfAnswer();
	const before = tableCounts();
	const answer = await getPdf("?id=doi%3A10.1%2Fa", OWNER);
	assert.equal(answer.status, 200);
	assert.equal(answer.headers.get("Content-Type"), "application/pdf");
	assert.equal(
		answer.headers.get("Content-Disposition"),
		'inline; filename="foo23a.pdf"',
	);
	assert.equal(answer.headers.get("X-Content-Type-Options"), "nosniff");
	assert.match(answer.headers.get("Cache-Control") ?? "", /^private\b/);
	assert.deepEqual(Buffer.from(await answer.arrayBuffer()), PDF_BYTES);
	assert.deepEqual(asked, [PMLR_PDF]);
	assert.deepEqual(tableCounts(), before);
});

describe("which address the route fetches", () => {
	test("security: the PDF route takes a paper's id and fetches only that paper's stored published PDF, never an address from the request", async () => {
		storePaper("doi:10.1/a", { camera_ready_pdf: PMLR_PDF });
		storePaper("doi:10.1/b", {
			camera_ready_pdf: FRONTIERS_PDF,
			url: "https://www.frontiersin.org/other",
		});
		storePaper("doi:10.1/c", { url: "https://raw.githubusercontent.com/c" });
		upstream = () => pdfAnswer();
		const evil = encodeURIComponent(
			"https://raw.githubusercontent.com/evil.pdf",
		);

		const withExtras = await getPdf(
			`?id=doi%3A10.1%2Fa&url=${evil}&pdf=${evil}&camera_ready_pdf=${evil}`,
			OWNER,
		);
		assert.equal(withExtras.status, 200);
		assert.deepEqual(asked, [PMLR_PDF]);

		asked.length = 0;
		assert.equal((await getPdf(`?url=${evil}`, OWNER)).status, 400);
		assert.equal((await getPdf(`?id=&url=${evil}`, OWNER)).status, 400);
		assert.equal((await getPdf(`?id=${"x".repeat(2001)}`, OWNER)).status, 400);
		assert.equal((await getPdf("?id=doi%3A10.1%2Fc", OWNER)).status, 404);
		assert.deepEqual(asked, []);
	});

	test("security: the PDF route refuses a stored PDF on a host not on the relay list, and does not follow a redirect off https or to an unlisted host", async () => {
		const refused = [
			"https://evil.example.org/x.pdf",
			"https://raw.githubusercontent.com.evil.example.org/x.pdf",
			"https://evilraw.githubusercontent.com/x.pdf",
			"http://raw.githubusercontent.com/x.pdf",
			"https://user@raw.githubusercontent.com/x.pdf",
			"https://raw.githubusercontent.com:8443/x.pdf",
		];
		for (const [index, address] of refused.entries()) {
			storePaper(`doi:10.1/r${index}`, { camera_ready_pdf: address });
		}
		upstream = () => pdfAnswer();
		for (const index of refused.keys()) {
			const answer = await getPdf(`?id=doi%3A10.1%2Fr${index}`, OWNER);
			assert.equal(answer.status, 403, refused[index]);
		}
		assert.deepEqual(asked, []);

		storePaper("doi:10.1/redirect", { camera_ready_pdf: PMLR_PDF });
		const offLimits = [
			"http://raw.githubusercontent.com/x.pdf",
			"https://evil.example.org/x.pdf",
			"https://raw.githubusercontent.com.evil.example.org/x.pdf",
		];
		for (const target of offLimits) {
			asked.length = 0;
			upstream = (url) =>
				url === PMLR_PDF
					? new Response(null, { status: 302, headers: { location: target } })
					: pdfAnswer();
			const answer = await getPdf("?id=doi%3A10.1%2Fredirect", OWNER);
			assert.equal(answer.status, 302, target);
			assert.equal(answer.headers.get("Location"), PMLR_PDF, target);
			assert.deepEqual(asked, [PMLR_PDF], target);
		}

		asked.length = 0;
		upstream = (url) =>
			url === PMLR_PDF
				? new Response(null, {
						status: 302,
						headers: { location: FRONTIERS_PDF },
					})
				: pdfAnswer();
		const onList = await getPdf("?id=doi%3A10.1%2Fredirect", OWNER);
		assert.equal(onList.status, 200);
		assert.deepEqual(asked, [PMLR_PDF, FRONTIERS_PDF]);

		asked.length = 0;
		upstream = (url) =>
			new Response(null, { status: 302, headers: { location: `${url}?x` } });
		const looping = await getPdf("?id=doi%3A10.1%2Fredirect", OWNER);
		assert.equal(looping.status, 302);
		assert.equal(looping.headers.get("Location"), PMLR_PDF);
		assert.ok(asked.length <= 5, `followed ${asked.length} redirects`);
	});
});

test("security: the PDF route refuses a request without the owner's Access token", async () => {
	storePaper("doi:10.1/a", { camera_ready_pdf: PMLR_PDF });
	upstream = () => pdfAnswer();
	const noToken = await getPdf("?id=doi%3A10.1%2Fa", null);
	assert.equal(noToken.status, 403);
	const otherPerson = await getPdf("?id=doi%3A10.1%2Fa", {
		email: "someone@example.com",
	});
	assert.equal(otherPerson.status, 403);
	const post = await worker.fetch(
		new Request(`${SITE_ORIGIN}${PDF_ROUTE}?id=doi%3A10.1%2Fa`, {
			method: "POST",
		}),
		env,
	);
	assert.equal(post.status, 405);
	assert.deepEqual(asked, []);
});

test("the PDF route answers 404 for an unknown paper and sends the reader on when the host's answer is not a PDF", async () => {
	storePaper("doi:10.1/a", { camera_ready_pdf: PMLR_PDF });
	storePaper("doi:10.1/none", {});
	upstream = () => pdfAnswer();
	assert.equal((await getPdf("?id=doi%3A10.1%2Funknown", OWNER)).status, 404);
	assert.equal((await getPdf("?id=doi%3A10.1%2Fnone", OWNER)).status, 404);
	assert.deepEqual(asked, []);

	const notPdf: Response[] = [
		new Response("<html>sign in</html>", {
			status: 200,
			headers: { "content-type": "text/html" },
		}),
		pdfAnswer(Buffer.from("<html>an octet-stream page</html>")),
		new Response("gone", { status: 404 }),
		new Response("down", { status: 503 }),
	];
	for (const answer of notPdf) {
		upstream = () => answer;
		assert.equal((await getPdf("?id=doi%3A10.1%2Fa", OWNER)).status, 302);
	}
	upstream = () => {
		throw new TypeError("network down");
	};
	assert.equal((await getPdf("?id=doi%3A10.1%2Fa", OWNER)).status, 302);
});

const PAGE = "https://publisher.example.org/papers/a";

function storePublished(id: string, page: string) {
	storePaper(id, {
		camera_ready_pdf: PMLR_PDF,
		camera_ready: { url: page, venue: "ICML 2026", from: page },
	});
}

test("a PDF the publisher refuses opens the publisher's page", async () => {
	storePublished("doi:10.1/a", PAGE);
	upstream = () => new Response("sign in", { status: 403 });
	const answer = await getPdf("?id=doi%3A10.1%2Fa", OWNER);
	assert.equal(answer.status, 302);
	assert.equal(answer.headers.get("Location"), PAGE);
	assert.equal(answer.headers.get("Cache-Control"), "no-store");
	assert.equal(answer.headers.get("Referrer-Policy"), "no-referrer");
});

test("security: a refused PDF sends the reader only to the paper's stored address", async () => {
	storePublished("doi:10.1/a", PAGE);
	const evil = "https://evil.example.org/";
	upstream = () =>
		new Response(null, { status: 403, headers: { location: evil } });
	const query = `?id=doi%3A10.1%2Fa&page=${evil}&url=${evil}`;
	const answer = await getPdf(query, OWNER);
	assert.equal(answer.headers.get("Location"), PAGE);

	storePublished("doi:10.1/b", "javascript:alert(1)");
	const script = await getPdf("?id=doi%3A10.1%2Fb", OWNER);
	assert.equal(script.headers.get("Location"), PMLR_PDF);
});

describe("opening a large PDF", () => {
	test("the PDF route passes on the host's file size and says it serves parts of the file", async () => {
		storePaper("doi:10.1/a", { camera_ready_pdf: PMLR_PDF });
		upstream = () =>
			pdfAnswer(PDF_BYTES, {
				"content-length": String(PDF_BYTES.length),
				"accept-ranges": "bytes",
			});
		const answer = await getPdf("?id=doi%3A10.1%2Fa", OWNER);
		assert.equal(answer.status, 200);
		assert.equal(
			answer.headers.get("Content-Length"),
			String(PDF_BYTES.length),
		);
		assert.equal(answer.headers.get("Accept-Ranges"), "bytes");
		assert.deepEqual(Buffer.from(await answer.arrayBuffer()), PDF_BYTES);
	});

	test("a request for part of a PDF gets that part from the host, answered as 206 with its range", async () => {
		storePaper("doi:10.1/a", { camera_ready_pdf: PMLR_PDF });
		const part = PDF_BYTES.subarray(100, 200);
		upstream = (_url, init) => {
			assert.equal(rangeAsked(init), "bytes=100-199");
			return new Response(new Uint8Array(part), {
				status: 206,
				headers: {
					"content-type": "application/octet-stream",
					"content-length": String(part.length),
					"content-range": `bytes 100-199/${PDF_BYTES.length}`,
				},
			});
		};
		const answer = await getPdf("?id=doi%3A10.1%2Fa", OWNER, {
			Range: "bytes=100-199",
		});
		assert.equal(answer.status, 206);
		assert.equal(
			answer.headers.get("Content-Range"),
			`bytes 100-199/${PDF_BYTES.length}`,
		);
		assert.equal(answer.headers.get("Content-Type"), "application/pdf");
		assert.deepEqual(Buffer.from(await answer.arrayBuffer()), part);
	});

	test("security: the PDF route sends the host only a well-formed byte range, and a part starting at the first byte must still start like a PDF", async () => {
		storePaper("doi:10.1/a", { camera_ready_pdf: PMLR_PDF });
		const ranges: (string | null)[] = [];
		upstream = (_url, init) => {
			ranges.push(rangeAsked(init));
			return pdfAnswer();
		};
		for (const malformed of [
			"bytes=0-1 X-Evil: 1",
			"items=0-10",
			"bytes=0-1,5-9",
			"bytes=a-b",
		]) {
			const answer = await getPdf("?id=doi%3A10.1%2Fa", OWNER, {
				Range: malformed,
			});
			assert.equal(answer.status, 200, malformed);
		}
		assert.deepEqual(ranges, [null, null, null, null]);

		upstream = () =>
			new Response("<html>a page</html>", {
				status: 206,
				headers: {
					"content-type": "application/octet-stream",
					"content-range": "bytes 0-18/19",
				},
			});
		const fake = await getPdf("?id=doi%3A10.1%2Fa", OWNER, {
			Range: "bytes=0-18",
		});
		assert.equal(fake.status, 502);
	});
});
