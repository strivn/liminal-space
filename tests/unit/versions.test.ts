import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import { findVersions, readPage } from "../../scripts/scout/web/versions.ts";
import type { JsonObject } from "../../shared/narrow.ts";
import {
	type Access,
	migratedDatabase,
	startAccess,
	workerEnv,
} from "../fixtures/worker-in-node.ts";
import { closeServers, serve } from "../support/local-server.ts";
import { workerModule } from "../support/owner-worker.ts";

type Answer = {
	status?: number;
	type?: string;
	body?: string;
	hang?: boolean;
	headers?: Record<string, string>;
};

const ENV_NAMES = [
	"CROSSREF_API",
	"OPENALEX_API",
	"DOI_BASE",
	"VERSIONS_BASE",
	"VERSIONS_TIMEOUT_MS",
];
const KAFKA = "Kafka in the Age of AI and the Futility of Privacy as Control";
const PARROTS = "On the Dangers of Stochastic Parrots";
const BU_PAGE = "https://scholarship.law.bu.edu/faculty_scholarship/3820";
const SSRN_PREPRINT = {
	server: "SSRN",
	url: "https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4685553",
	pdf: "https://papers.ssrn.com/sol3/Delivery.cfm?abstractid=4685553&mirid=1&type=2",
	doi: "10.2139/ssrn.4685553",
};

afterEach(async () => {
	await closeServers();
	for (const name of ENV_NAMES) {
		delete process.env[name];
	}
});

function fixture(name: string) {
	return readFileSync(
		new URL(`../fixtures/versions/${name}`, import.meta.url),
		"utf8",
	);
}

function json(value: unknown): Answer {
	return { type: "application/json", body: JSON.stringify(value) };
}

async function standIn(answers: Record<string, Answer>) {
	const asked: string[] = [];
	const base = await serve(
		(incoming: IncomingMessage, outgoing: ServerResponse) => {
			const path = new URL(incoming.url ?? "/", "http://stand-in").pathname;
			asked.push(path);
			const answer = answers[path];
			if (answer?.hang) {
				return;
			}
			outgoing.writeHead(answer?.status ?? (answer ? 200 : 404), {
				"content-type": answer?.type ?? "text/html",
				...answer?.headers,
			});
			outgoing.end(answer?.body ?? "");
		},
	);
	process.env.CROSSREF_API = base;
	process.env.OPENALEX_API = `${base}/openalex`;
	process.env.DOI_BASE = `${base}/doi`;
	process.env.VERSIONS_BASE = base;
	return { asked: asked };
}

function paper(id: string, title: string, firstAuthor: string): JsonObject {
	return {
		id: id,
		type: "paper",
		title: title,
		authors: [firstAuthor, "Second Author"],
		url: `https://doi.org/${id.replace(/^doi:/, "")}`,
	};
}

function citationPage(tags: {
	title: string;
	authors: string[];
	journal?: string;
	pdf?: string;
}) {
	const meta = (name: string, content: string) =>
		`<meta name="${name}" content="${content}">`;
	return {
		body: [
			meta("citation_title", tags.title),
			...tags.authors.map((author) => meta("citation_author", author)),
			...(tags.journal ? [meta("citation_journal_title", tags.journal)] : []),
			...(tags.pdf ? [meta("citation_pdf_url", tags.pdf)] : []),
		].join("\n"),
	};
}

function crossrefAnswer(name: string, change: JsonObject = {}): Answer {
	const record = JSON.parse(fixture(name));
	return json({ ...record, message: { ...record.message, ...change } });
}

function openalexAnswer(locations?: JsonObject[], title = KAFKA): Answer {
	const answer = JSON.parse(fixture("openalex-ssrn.json"));
	const work = answer.results[0];
	return json({
		results: [
			{ ...work, title: title, locations: locations ?? work.locations },
		],
	});
}

function location(landing: string, type: string, change: JsonObject = {}) {
	return {
		doi: null,
		landing_page_url: landing,
		pdf_url: null,
		source: { display_name: "A source", type: type },
		...change,
	};
}

const KAFKA_ROUTES = {
	"/works/10.2139/ssrn.4685553": crossrefAnswer("crossref-ssrn.json"),
	"/openalex/works": openalexAnswer(),
	"/faculty_scholarship/3820": { body: fixture("bu-law-page.html") },
};
const KAFKA_PAPER = paper(
	"doi:10.2139/ssrn.4685553",
	KAFKA,
	"Daniel J. Solove",
);

describe("the published version", () => {
	test("a published DOI paper's PDF is the PDF link Crossref lists", async () => {
		const { asked } = await standIn({
			"/works/10.1145/3442188.3445922": crossrefAnswer("crossref-acm.json"),
			"/openalex/works": json({ results: [] }),
		});
		const found = await findVersions(
			paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
		);
		expect(found.camera_ready_pdf).toBe(
			"https://dl.acm.org/doi/pdf/10.1145/3442188.3445922",
		);
		expect(asked).not.toContain("/doi/10.1145/3442188.3445922");
	});

	test("a published PDF is read from the page's citation_pdf_url when Crossref lists none", async () => {
		await standIn({
			"/works/10.1145/3442188.3445922": crossrefAnswer("crossref-acm.json", {
				link: [],
			}),
			"/openalex/works": json({ results: [] }),
			"/doi/10.1145/3442188.3445922": citationPage({
				title: PARROTS,
				authors: ["Bender, Emily M.", "Gebru, Timnit"],
				pdf: "https://publisher.example.org/papers/parrots.pdf",
			}),
		});
		const found = await findVersions(
			paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
		);
		expect(found.camera_ready_pdf).toBe(
			"https://publisher.example.org/papers/parrots.pdf",
		);
	});

	test("an SSRN preprint gets the published version OpenAlex lists from a journal or a repository", async () => {
		await standIn(KAFKA_ROUTES);
		const fromRepository = await findVersions(KAFKA_PAPER);
		expect(fromRepository.camera_ready).toMatchObject({
			url: BU_PAGE,
			venue: "Boston University Law Review",
		});
		expect(fromRepository.camera_ready?.from).toContain(
			"/openalex/works?filter=doi:10.2139%2Fssrn.4685553",
		);
		expect(fromRepository.camera_ready_pdf).toBe(
			"https://scholarship.law.bu.edu/cgi/viewcontent.cgi?article=4797&context=faculty_scholarship",
		);
		await closeServers();
		await standIn({
			...KAFKA_ROUTES,
			"/openalex/works": openalexAnswer([
				location("https://doi.org/10.2139/ssrn.4685553", "repository"),
				location("https://journal.example.org/articles/7", "journal", {
					doi: "https://doi.org/10.1234/jex.7",
				}),
			]),
			"/articles/7": citationPage({
				title: KAFKA,
				authors: ["Solove, Daniel J."],
				journal: "Journal of Examples",
				pdf: "https://journal.example.org/articles/7.pdf",
			}),
		});
		const fromJournal = await findVersions(KAFKA_PAPER);
		expect(fromJournal.camera_ready).toMatchObject({
			url: "https://journal.example.org/articles/7",
			venue: "Journal of Examples",
			doi: "10.1234/jex.7",
		});
		expect(fromJournal.camera_ready_pdf).toBe(
			"https://journal.example.org/articles/7.pdf",
		);
	});

	test("a citation_pdf_url without a scheme is read as an address on the page's own host", () => {
		const page = readFileSync(
			new URL("../fixtures/proceedings/colm-paper.html", import.meta.url),
			"utf8",
		);
		expect(
			readPage(
				page,
				"https://proceedings.colm.cc/paper_files/paper/2026/hash/0123456789abcdef0123456789abcdef-Abstract-Conference.html",
			).pdf,
		).toBe(
			"https://proceedings.colm.cc/paper_files/paper/2026/file/0123456789abcdef0123456789abcdef-Paper-Conference.pdf",
		);
	});

	test("a Crossref type of posted-content marks a DOI paper as a preprint", async () => {
		await standIn({
			"/works/10.1101/2026.01.01.123456": crossrefAnswer("crossref-ssrn.json", {
				DOI: "10.1101/2026.01.01.123456",
				institution: [{ name: "bioRxiv" }],
				link: [
					{
						URL: "https://www.biorxiv.org/content/10.1101/2026.01.01.123456.full.pdf",
						"content-type": "application/pdf",
					},
				],
			}),
			"/openalex/works": json({ results: [] }),
		});
		const found = await findVersions(
			paper("doi:10.1101/2026.01.01.123456", KAFKA, "Daniel J. Solove"),
		);
		expect(found.preprint).toEqual({
			server: "bioRxiv",
			url: "https://doi.org/10.1101/2026.01.01.123456",
			doi: "10.1101/2026.01.01.123456",
		});
		expect(found.camera_ready_pdf).toBeUndefined();
	});
});

describe("the preprint", () => {
	test("an SSRN preprint's PDF is built from its abstract id", async () => {
		await standIn(KAFKA_ROUTES);
		const found = await findVersions(KAFKA_PAPER);
		expect(found.preprint).toEqual(SSRN_PREPRINT);
	});

	test("a published DOI paper gets the arXiv or SSRN preprint OpenAlex lists", async () => {
		const routes = {
			"/works/10.1145/3442188.3445922": crossrefAnswer("crossref-acm.json"),
		};
		await standIn({
			...routes,
			"/openalex/works": openalexAnswer(
				[
					location("https://doi.org/10.1145/3442188.3445922", "conference"),
					location("https://arxiv.org/abs/2101.00001v2", "repository", {
						pdf_url: "https://arxiv.org/pdf/2101.00001v2",
					}),
				],
				PARROTS,
			),
		});
		const entry = paper(
			"doi:10.1145/3442188.3445922",
			PARROTS,
			"Daniel J. Solove",
		);
		expect((await findVersions(entry)).preprint).toEqual({
			server: "arXiv",
			url: "https://arxiv.org/abs/2101.00001",
			pdf: "https://arxiv.org/pdf/2101.00001",
		});
		await closeServers();
		await standIn({
			...routes,
			"/openalex/works": openalexAnswer(
				[
					location("https://doi.org/10.1145/3442188.3445922", "conference"),
					location(
						"https://papers.ssrn.com/sol3/papers.cfm?abstract_id=3753145",
						"repository",
						{ doi: "https://doi.org/10.2139/ssrn.3753145" },
					),
				],
				PARROTS,
			),
		});
		expect((await findVersions(entry)).preprint).toEqual({
			server: "SSRN",
			url: "https://papers.ssrn.com/sol3/papers.cfm?abstract_id=3753145",
			pdf: "https://papers.ssrn.com/sol3/Delivery.cfm?abstractid=3753145&mirid=1&type=2",
			doi: "10.2139/ssrn.3753145",
		});
	});

	test("a posted-content record's preprint carries the paper's own DOI", async () => {
		await standIn(KAFKA_ROUTES);
		const found = await findVersions(KAFKA_PAPER);
		expect(found.preprint?.doi).toBe("10.2139/ssrn.4685553");
	});
});

describe("checks", () => {
	test("a DOI with a . or .. path segment is refused before its published version is looked up", async () => {
		const { asked } = await standIn({
			...KAFKA_ROUTES,
			"/doi/10.2139/ssrn.4685553": citationPage({
				title: KAFKA,
				authors: ["Solove, Daniel"],
				pdf: "https://publisher.example.org/papers/kafka.pdf",
			}),
		});
		const found = await findVersions(
			paper(
				"doi:10.1/../../works/10.2139/ssrn.4685553",
				KAFKA,
				"Daniel J. Solove",
			),
		);

		expect(found.camera_ready_pdf).toBeUndefined();
		expect(asked.filter((path) => path.startsWith("/works/"))).toEqual([]);
		expect(asked.filter((path) => path.startsWith("/doi/"))).toEqual([]);
	});

	test("a version is linked only when its title and first author's surname match the paper's", async () => {
		const refused = [
			{
				name: "another title",
				page: citationPage({
					title: "A Different Paper Entirely",
					authors: ["Solove, Daniel"],
					journal: "Boston University Law Review",
				}),
				work: KAFKA,
			},
			{
				name: "another first author",
				page: citationPage({
					title: KAFKA,
					authors: ["Doe, Jane", "Roe, Richard"],
					journal: "Boston University Law Review",
				}),
				work: KAFKA,
			},
			{
				name: "OpenAlex's work is another paper",
				page: { body: fixture("bu-law-page.html") },
				work: "A Different Paper Entirely",
			},
		];
		for (const each of refused) {
			await standIn({
				...KAFKA_ROUTES,
				"/openalex/works": openalexAnswer(undefined, each.work),
				"/faculty_scholarship/3820": each.page,
			});
			const found = await findVersions(KAFKA_PAPER);
			expect(found.camera_ready, each.name).toBeUndefined();
			expect(found.camera_ready_pdf, each.name).toBeUndefined();
			await closeServers();
		}
	});

	test("a page that refuses or times out leaves the paper's versions as they were", async () => {
		process.env.VERSIONS_TIMEOUT_MS = "300";
		for (const refusal of [{ status: 403 }, { hang: true }]) {
			await standIn({ ...KAFKA_ROUTES, "/faculty_scholarship/3820": refusal });
			const found = await findVersions(KAFKA_PAPER);
			expect(found).toEqual({ preprint: SSRN_PREPRINT });
			await closeServers();
		}
		await standIn({
			"/works/10.1145/3442188.3445922": { status: 403 },
			"/openalex/works": { hang: true },
		});
		const refused = await findVersions(
			paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
		);
		expect(refused).toEqual({});
	});

	test("limit: a page and a JSON service that give no answer are both given up after the time limit", async () => {
		process.env.VERSIONS_TIMEOUT_MS = "300";
		const printed = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			for (const path of ["/faculty_scholarship/3820", "/openalex/works"]) {
				printed.mockClear();
				await standIn({ ...KAFKA_ROUTES, [path]: { hang: true } });
				await findVersions(KAFKA_PAPER);
				expect(printed.mock.calls.join("\n"), path).toContain(
					"gave no answer within 0.3 seconds",
				);
				await closeServers();
			}
		} finally {
			printed.mockRestore();
		}
	});

	test("an address that is not https, or names this machine or a private network, is never stored", async () => {
		const bad = [
			"http://dl.acm.org/doi/pdf/10.1145/3442188.3445922",
			"https://127.0.0.1/paper.pdf",
			"https://192.168.1.5/paper.pdf",
			"https://169.254.169.254/latest/paper.pdf",
			"https://localhost/paper.pdf",
			"https://[::1]/paper.pdf",
			"javascript:alert(1)",
		];
		const links = bad.map((url) => ({
			URL: url,
			"content-type": "application/pdf",
			"content-version": "vor",
		}));
		await standIn({
			"/works/10.1145/3442188.3445922": crossrefAnswer("crossref-acm.json", {
				link: links,
			}),
			"/openalex/works": json({ results: [] }),
			"/doi/10.1145/3442188.3445922": citationPage({
				title: PARROTS,
				authors: ["Bender, Emily M."],
				pdf: "https://10.0.0.8/paper.pdf",
			}),
		});
		const found = await findVersions(
			paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
		);
		expect(found.camera_ready_pdf).toBeUndefined();
		await closeServers();
		const { asked } = await standIn({
			...KAFKA_ROUTES,
			"/openalex/works": openalexAnswer([
				location(
					"http://scholarship.law.bu.edu/faculty_scholarship/3820",
					"repository",
				),
				location("https://169.254.169.254/latest/meta-data", "journal"),
				location("https://localhost/articles/7", "journal"),
				location("https://[::1]/articles/7", "journal"),
			]),
		});
		const fromLocations = await findVersions(KAFKA_PAPER);
		expect(fromLocations.camera_ready).toBeUndefined();
		expect(asked).toEqual(["/works/10.2139/ssrn.4685553", "/openalex/works"]);
	});

	test("a DOI holding # or ? is requested with them escaped, so they never end the path", async () => {
		const { asked } = await standIn({
			"/works/10.1000/a%23b%3Fc": crossrefAnswer("crossref-acm.json", {
				link: [],
			}),
			"/openalex/works": json({ results: [] }),
		});
		await findVersions(paper("doi:10.1000/a#b?c", PARROTS, "Emily M. Bender"));
		expect(asked).toContain("/works/10.1000/a%23b%3Fc");
		expect(asked).toContain("/doi/10.1000/a%23b%3Fc");
	});

	type Result = { id: string; outcome: string; fields?: string[] };
	type PushModule = {
		push(
			db: unknown,
			items: { date: string; entry: JsonObject }[],
			count: (cost: { rowsRead: number; rowsWritten: number }) => void,
		): Promise<{ results: Result[] }>;
	};
	let pushing: PushModule;
	let access: Access;

	beforeAll(async () => {
		pushing = await workerModule<PushModule>("push.ts");
		access = await startAccess();
	});

	afterAll(async () => {
		await access.close();
	});

	test("a stored paper gets the versions it lacks through the push's fill", async () => {
		const sqlite = migratedDatabase();
		const db = workerEnv(access, sqlite).DB;
		const stored = { ...KAFKA_PAPER, abstract: "An abstract." };
		const versions = {
			camera_ready: {
				url: BU_PAGE,
				venue: "Boston University Law Review",
				from: "https://api.openalex.org/works?filter=doi:10.2139%2Fssrn.4685553",
			},
			camera_ready_pdf:
				"https://scholarship.law.bu.edu/cgi/viewcontent.cgi?article=4797&context=faculty_scholarship",
			preprint: SSRN_PREPRINT,
		};
		await pushing.push(db, [{ date: "2026-11-20", entry: stored }], () => {});
		const answer = await pushing.push(
			db,
			[{ date: "2026-11-29", entry: { ...stored, ...versions } }],
			() => {},
		);
		expect(answer.results).toEqual([
			{
				id: "doi:10.2139/ssrn.4685553",
				outcome: "filled",
				fields: ["camera_ready", "camera_ready_pdf", "preprint"],
			},
		]);
		const row = sqlite
			.prepare("SELECT json FROM entries WHERE id = ?")
			.get("doi:10.2139/ssrn.4685553");
		expect(JSON.parse(String(row?.json))).toEqual({ ...stored, ...versions });
	});
});

test("a DOI paper whose Crossref record already gave a published PDF does not fetch camera_ready.url to replace it", async () => {
	const { asked } = await standIn({
		"/works/10.1145/3442188.3445922": crossrefAnswer("crossref-acm.json"),
		"/openalex/works": json({ results: [] }),
		"/proceedings/parrots": citationPage({
			title: PARROTS,
			authors: ["Bender, Emily M.", "Gebru, Timnit"],
			pdf: "https://publisher.example.org/papers/parrots-other.pdf",
		}),
	});
	const found = await findVersions({
		...paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
		camera_ready: {
			url: "https://publisher.example.org/proceedings/parrots",
			venue: "FAccT 2021",
			from: "https://api.crossref.org/works?filter=prefix:10.1145",
		},
	});
	expect(found.camera_ready_pdf).toBe(
		"https://dl.acm.org/doi/pdf/10.1145/3442188.3445922",
	);
	expect(asked).not.toContain("/proceedings/parrots");
});

test("a published PDF whose host sends it as a download and is not on the relay list has its host named in the log", async () => {
	const logged = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		const download = {
			type: "application/octet-stream",
			headers: { "content-disposition": 'attachment; filename="p.pdf"' },
		};
		await standIn({
			"/works/10.1145/3442188.3445922": crossrefAnswer("crossref-acm.json", {
				link: [],
			}),
			"/openalex/works": json({ results: [] }),
			"/doi/10.1145/3442188.3445922": citationPage({
				title: PARROTS,
				authors: ["Bender, Emily M."],
				pdf: "https://downloads.example.org/papers/parrots.pdf",
			}),
			"/papers/parrots.pdf": download,
		});
		const found = await findVersions(
			paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
		);
		expect(found.camera_ready_pdf).toBe(
			"https://downloads.example.org/papers/parrots.pdf",
		);
		expect(logged.mock.calls.flat().join("\n")).toContain(
			"downloads.example.org",
		);

		logged.mockClear();
		await closeServers();
		const { asked } = await standIn({
			"/works/10.1145/3442188.3445922": crossrefAnswer("crossref-acm.json", {
				link: [],
			}),
			"/openalex/works": json({ results: [] }),
			"/doi/10.1145/3442188.3445922": citationPage({
				title: PARROTS,
				authors: ["Bender, Emily M."],
				pdf: "https://raw.githubusercontent.com/mlresearch/v1/a.pdf",
			}),
			"/mlresearch/v1/a.pdf": download,
		});
		const relayed = await findVersions(
			paper("doi:10.1145/3442188.3445922", PARROTS, "Emily M. Bender"),
		);
		expect(relayed.camera_ready_pdf).toBe(
			"https://raw.githubusercontent.com/mlresearch/v1/a.pdf",
		);
		expect(asked).not.toContain("/mlresearch/v1/a.pdf");
		expect(logged.mock.calls.flat().join("\n")).not.toContain(
			"raw.githubusercontent.com",
		);
	} finally {
		logged.mockRestore();
	}
});
