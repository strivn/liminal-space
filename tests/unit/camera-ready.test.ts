import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import { sourceLimit } from "../../scripts/lib/http.ts";
import { proceedingsLines } from "../../scripts/scout/plan/interests.ts";
import {
	buildPublishedIndex,
	matchPublished,
	readProceedings,
} from "../../scripts/scout/proceedings/camera-ready.ts";
import { digestText, entriesOfLine } from "../support/entries.ts";
import { expectLinearReading } from "../support/growth.ts";
import { closeServers, serve } from "../support/local-server.ts";
import {
	removeTempFolders,
	runScript,
	runScriptProcess,
	scriptPath,
	tempFolder,
} from "../support/run-script.ts";

const SCRIPT = scriptPath("scout/proceedings/camera-ready.ts");
const TODAY = "2026-11-24";
const PMLR = "https://proceedings.mlr.press/v306/assets/bib/bibliography.bib";
const FACCT_CONTAINER =
	"Proceedings of the 2026 ACM Conference on Fairness, Accountability, and Transparency";

afterEach(closeServers);
afterAll(removeTempFolders);

const ICML_BIB = `@InProceedings{pmlr-v306-shapira26a,
  title = {How {RLHF} Amplifies Sycophancy},
  author = {Shapira, Itai and Benade, Gerdus},
  url = {https://proceedings.mlr.press/v306/shapira26a.html}
}
@InProceedings{pmlr-v306-old26a,
  title = {An Older Paper},
  author = {Older, Ada},
  url = {https://proceedings.mlr.press/v306/old26a.html}
}
@InProceedings{pmlr-v306-elsewhere26a,
  title = {A Paper Linked Elsewhere},
  author = {Away, Ben},
  url = {https://elsewhere.example/paper.html}
}
`;

function crossrefAnswer(container: string) {
	return JSON.stringify({
		status: "ok",
		message: {
			items: [
				{
					DOI: "10.1145/3805689.3806475",
					title: [
						"Crowding Out the Noise: Algorithmic Collective Action Under Differential Privacy",
					],
					"container-title": [container],
					author: [{ given: "Rushabh", family: "Solanki" }],
				},
			],
		},
	});
}

function paperEntry(n: number, title: string, author: string, venue?: string) {
	return {
		id: `arxiv:2601.0000${n}`,
		type: "paper",
		title: title,
		authors: [author],
		url: `https://arxiv.org/abs/2601.0000${n}`,
		venue: venue,
	};
}

const rlhf = (venue?: string) =>
	paperEntry(2, "How RLHF Amplifies Sycophancy", "Itai Shapira", venue);
const olderPaper = (venue: string) =>
	paperEntry(1, "An Older Paper", "Ada Older", venue);
const COLLECTIVE_ACTION = paperEntry(
	3,
	"Crowding Out the Noise: Algorithmic Collective Action Under Differential Privacy",
	"Rushabh Solanki",
);

async function proceedingsStandIn(
	answers: Record<string, { status: number; body: string }>,
) {
	const requests: string[] = [];
	const base = await serve((incoming, outgoing) => {
		const path = new URL(incoming.url ?? "/", "http://x").pathname;
		requests.push(path);
		const answer = answers[path] ?? { status: 404, body: "" };
		outgoing.writeHead(answer.status);
		outgoing.end(answer.body);
	});
	return { base, requests };
}

async function fill(
	lines: unknown[][],
	answers: Record<string, { status: number; body: string }>,
	args: string[] = [],
	options: {
		extraProceedings?: string;
		dates?: string[];
		start?: typeof runScript;
	} = {},
) {
	const folder = tempFolder("camera-ready-");
	const interests = join(folder, "interests.md");
	writeFileSync(
		interests,
		`## Proceedings
- ICML 2026: ${PMLR}
- FAccT 2026: https://api.crossref.org/works?filter=prefix:10.1145 (${FACCT_CONTAINER})
- PETS 2026: https://petsymposium.org/popets/2026/
${options.extraProceedings ?? ""}`,
	);
	const file = join(folder, "digests.js");
	const dates = options.dates ?? ["2026-11-01", TODAY];
	writeFileSync(
		file,
		`${lines.map((entries, i) => digestText(dates[i] ?? TODAY, entries)).join("\n")}\n`,
	);
	const stand = await proceedingsStandIn(answers);
	const ran = await (options.start ?? runScript)(SCRIPT, [file, ...args], {
		INTERESTS_FILE: interests,
		PROCEEDINGS_BASE: stand.base,
		LIMINAL_TODAY: TODAY,
		CROSSREF_GAP_MS: "0",
	});
	const written = readFileSync(file, "utf8").trim().split("\n");
	return { ran, written: written.map(entriesOfLine), requests: stand.requests };
}

const ICML_FILE = {
	"/v306/assets/bib/bibliography.bib": { status: 200, body: ICML_BIB },
};

test("The proceedings lines in interests.md are read with their conference and address", () => {
	const markdown = `## Conferences
- ICML: https://icml.cc/static/virtual/data/icml-2026-orals-posters.json

## Proceedings
Where each conference edition publishes its final papers.
- ICML 2026: https://proceedings.mlr.press/v306/assets/bib/bibliography.bib
- FAccT 2026: https://api.crossref.org/works?filter=prefix:10.1145 (Proceedings of FAccT 2026)
- PETS 2026: ftp://petsymposium.org/popets/2026/

## Surprise (one per day)`;
	expect(proceedingsLines(markdown)).toEqual([
		{
			venue: "ICML 2026",
			url: "https://proceedings.mlr.press/v306/assets/bib/bibliography.bib",
			container: null,
		},
		{
			venue: "FAccT 2026",
			url: "https://api.crossref.org/works?filter=prefix:10.1145",
			container: "Proceedings of FAccT 2026",
		},
	]);
});

test.each([
	[
		"a PMLR BibTeX volume",
		"pmlr-bib",
		"https://proceedings.mlr.press/v306/x.bib",
		`@Proceedings{ICML2026,
  title =     {Proceedings of the 43rd International Conference on Machine Learning},
  volume =    306
}

@InProceedings{pmlr-v306-shapira26a,
  title = 	 {How {RLHF} Amplifies Sycophancy},
  author =       {Shapira, Itai and Benade, Gerdus and Procaccia, Ariel D.},
  pdf = 	 {https://raw.githubusercontent.com/mlresearch/v306/main/assets/shapira26a/shapira26a.pdf},
  url = 	 {https://proceedings.mlr.press/v306/shapira26a.html}
}
`,
		[
			{
				title: "How RLHF Amplifies Sycophancy",
				authors: ["Itai Shapira", "Gerdus Benade", "Ariel D. Procaccia"],
				url: "https://proceedings.mlr.press/v306/shapira26a.html",
			},
		],
	],
	[
		"BibTeX with nested braces, quoted fields, accents and a DOI",
		"pmlr-bib",
		"https://proceedings.mlr.press/v306/x.bib",
		`@InProceedings{nested-2026,
  title = {A {Deep {Neural}} Study of {M{\\"u}ller}
    and {Ili{\\'c}} Networks},
  author = {M{\\"u}ller, Hans and Garc{\\'i}a, Mar{\\'i}a and \\~nunez, Jos{\\'e}},
  url = "https://proceedings.mlr.press/v306/nested26a.html",
  doi = {10.1000/nested.2026}
}
`,
		[
			{
				title: "A Deep Neural Study of Muller and Ilic Networks",
				authors: ["Hans Muller", "Maria Garcia", "Jose nunez"],
				url: "https://proceedings.mlr.press/v306/nested26a.html",
				doi: "10.1000/nested.2026",
			},
		],
	],
	[
		"an ACL Anthology BibTeX volume",
		"anthology-bib",
		"https://aclanthology.org/volumes/x.bib",
		`@proceedings{acl-2026-long,
    title = "Proceedings of the 64th Annual Meeting",
    url = "https://aclanthology.org/2026.acl-long.0/"
}
@inproceedings{ilic-etal-2026-powerful,
    title = "Powerful Training-Free Membership Inference Against Fine-Tuned Autoregressive Language Models",
    author = "Ili{\\'c}, David  and
      Stanojevi{\\'c}, David",
    url = "https://aclanthology.org/2026.acl-long.640/",
}
`,
		[
			{
				title:
					"Powerful Training-Free Membership Inference Against Fine-Tuned Autoregressive Language Models",
				authors: ["David Ilic", "David Stanojevic"],
				url: "https://aclanthology.org/2026.acl-long.640/",
			},
		],
	],
	[
		"a proceedings.neurips.cc listing",
		"proceedings-listing",
		"https://proceedings.neurips.cc/paper_files/paper/2017",
		`<ul><li class="conference" data-track="conference">
    <div class="paper-content">
        <a title="paper title" href="/paper_files/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html">Attention is All you Need</a>
        <span class="paper-authors">Ashish Vaswani, Noam Shazeer, Niki Parmar</span>
    </div></li></ul>`,
		[
			{
				title: "Attention is All you Need",
				authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
				url: "https://proceedings.neurips.cc/paper_files/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html",
			},
		],
	],
	[
		"a PoPETs volume index",
		"popets-index",
		"https://petsymposium.org/popets/2026/",
		`<li><b><a href="popets-2026-0001.pdf">Editors&#x27; Introduction</a></b><br />
<li><b><a href="../2026/popets-2026-0002.php">Gaze3P: Gaze-Based Prediction of User-Perceived Privacy</a></b>
    [<a href="popets-2026-0002.pdf">PDF</a>]<br />
    <i>Mayar Elfares (University of Stuttgart, Germany), Ralf Küsters (University of Stuttgart, Germany)</i></li>`,
		[
			{
				title: "Gaze3P: Gaze-Based Prediction of User-Perceived Privacy",
				authors: ["Mayar Elfares", "Ralf Küsters"],
				url: "https://petsymposium.org/popets/2026/popets-2026-0002.php",
			},
		],
	],
	[
		"AAAI's OAI-PMH records",
		"oai-pmh",
		"https://ojs.aaai.org/index.php/AIES/oai",
		`<ListRecords><record><header><identifier>oai:ojs.aaai.org:article/43325</identifier></header>
<metadata><oai_dc:dc>
	<dc:title xml:lang="en-US">Rules or Character? Scaling Laws for AI Safety Design (Extended Abstract)</dc:title>
	<dc:creator>Lauscher, Anne</dc:creator>
	<dc:creator>A Pranav,  </dc:creator>
	<dc:identifier>https://ojs.aaai.org/index.php/AIES/article/view/43325</dc:identifier>
	<dc:identifier>10.1609/aies.v9i1.43325</dc:identifier>
</oai_dc:dc></metadata></record></ListRecords>`,
		[
			{
				title:
					"Rules or Character? Scaling Laws for AI Safety Design (Extended Abstract)",
				authors: ["Anne Lauscher", "A Pranav"],
				url: "https://ojs.aaai.org/index.php/AIES/article/view/43325",
			},
		],
	],
] as const)(
	"%s is read into each paper's title, authors and page",
	(_what, format, address, body, papers) => {
		expect(readProceedings(format, body, address)).toEqual(papers);
	},
);

test.each([
	[
		"a PoPETs index without authors",
		"popets-index",
		'<b><a href="x.php">a</a></b>',
		64,
	],
	[
		"a listing without authors",
		"proceedings-listing",
		'<a title="paper title" href="x">a</a>',
		512,
	],
	["an OAI record with unclosed titles", "oai-pmh", "<dc:title>", 256],
] as const)("%s takes time in step with its size", (_, format, unit, kib) => {
	expectLinearReading(unit, kib * 1024, (page) =>
		readProceedings(format, `<record>${page}`, "https://example.org/"),
	);
});

const LAYERNORM = "Transformers Don't Need LayerNorm at Inference Time";
const PROBING =
	"Sparse Linear Probing of Hidden Representations Across Many Deep Language";
const ROUTING = "Adaptive Routing in Large Sparse Mixture of Experts Language";
const LISTED = buildPublishedIndex(
	(
		[
			["Attention is All you Need", ["Ashish Vaswani", "Noam Shazeer"]],
			["Expert Evaluation", ["Kiana Jafari Meimandi", "Paul Rust"]],
			[
				"Small Transformers Don’t Need LayerNorm at Inference Time",
				["Luca Baroni", "Galvin Khara"],
			],
			[LAYERNORM, ["Luca Baroni", "Other Author"]],
			[LAYERNORM, ["Luca Baroni", "Galvin Khara"]],
			[`${ROUTING} Models`, ["Ada Lovelace", "Grace Hopper"]],
			[`${ROUTING} Architectures`, ["Ada Lovelace", "Grace Hopper"]],
			["Position:", ["Ada Lovelace"]],
			[`${PROBING} Models`, ["Ada Lovelace"]],
		] as const
	).map(([title, authors], at) => ({
		title: title,
		authors: [...authors],
		url: String(at),
	})),
);

test.each([
	[
		"the same title in other capitals",
		"Attention Is All You Need",
		["Ashish Vaswani"],
		"0",
	],
	["another first author", "Attention Is All You Need", ["Yann LeCun"], null],
	[
		"a first author whose surname has a second part",
		"Expert Evaluation",
		["Kiana Jafari"],
		"1",
	],
	[
		"a title with another apostrophe",
		"Small Transformers Don't Need LayerNorm at Inference Time",
		["Luca Baroni"],
		"2",
	],
	[
		"the first exact title before an earlier close one",
		LAYERNORM,
		["Luca Baroni", "Galvin Khara"],
		"3",
	],
	[
		"an exact title whose second author has no letters",
		LAYERNORM,
		["Luca Baroni", "12345"],
		"3",
	],
	["no authors", LAYERNORM, [], null],
	["a first author without letters", LAYERNORM, ["12345"], null],
	[
		"the first close title with the same two surnames",
		`${ROUTING} Systems`,
		["Ada Lovelace", "Grace Hopper", "Joel Schaeffer"],
		"5",
	],
	[
		"a close title of an author with earlier papers on the list",
		`${PROBING} Systems`,
		["Ada Lovelace"],
		"8",
	],
	[
		"a close title with another second author",
		`${ROUTING} Systems`,
		["Ada Lovelace", "Someone Else"],
		null,
	],
	[
		"a close title whose second author has no letters",
		`${ROUTING} Systems`,
		["Ada Lovelace", "12345"],
		null,
	],
	["a title without words to compare", "Vision:", ["Ada Lovelace"], null],
	[
		"an unrelated title by the same authors",
		"How RLHF Amplifies Flattery",
		["Ada Lovelace", "Grace Hopper"],
		null,
	],
])(
	"A paper is matched to its published version: %s",
	(_what, title, authors, url) => {
		expect(matchPublished({ title, authors }, LISTED)?.url ?? null).toBe(url);
	},
);

const PUBLISHED_RLHF = {
	url: "https://proceedings.mlr.press/v306/shapira26a.html",
	venue: "ICML 2026",
	from: PMLR,
};

test("The morning run fills only today's papers", async () => {
	const { ran, written } = await fill(
		[[olderPaper("ICML 2026")], [rlhf("ICML 2026")]],
		ICML_FILE,
	);
	expect(ran.code, ran.stderr).toBe(0);
	expect(written[1]?.[0]?.camera_ready).toEqual(PUBLISHED_RLHF);
	expect(written[0]?.[0]?.camera_ready).toBeUndefined();
});

test("The weekly check fills every paper with a venue and no published version, and fetches each proceedings file once", async () => {
	const { written, requests } = await fill(
		[[olderPaper("ICML 2026")], [rlhf("ICML 2026")]],
		ICML_FILE,
		["--all"],
	);
	expect(written.map((line) => line[0]?.camera_ready)).toMatchObject([
		{ url: "https://proceedings.mlr.press/v306/old26a.html" },
		{ url: PUBLISHED_RLHF.url },
	]);
	expect(requests).toEqual(["/v306/assets/bib/bibliography.bib"]);
});

test("A paper with no venue is matched against every proceedings file, and gets the DOI its record gives", async () => {
	const { written } = await fill(
		[
			[],
			[
				paperEntry(
					1,
					"DeepSEA: A Multilingual Evaluation Benchmark",
					"Jiuzhou Han",
				),
				paperEntry(
					2,
					"Gaze3P: Gaze-Based Prediction of User-Perceived Privacy",
					"Mayar Elfares",
				),
				COLLECTIVE_ACTION,
				rlhf(),
			],
		],
		{
			...ICML_FILE,
			"/volumes/2026.emnlp-main.bib": {
				status: 200,
				body: `@inproceedings{han-etal-2026-deepsea,
    title = "{D}eep{SEA}: A Multilingual Evaluation Benchmark",
    author = "Han, Jiuzhou  and
      Cohn, Trevor",
    url = "https://aclanthology.org/2026.emnlp-main.1/",
    doi = "10.18653/v1/2026.emnlp-main.1",
}
`,
			},
			"/popets/2026/": {
				status: 200,
				body: `<li><b><a href="../2026/popets-2026-0002.php">Gaze3P: Gaze-Based Prediction of User-Perceived Privacy</a></b>
    [<a href="popets-2026-0002.pdf">PDF</a>]<br />
    <i>Mayar Elfares (University of Stuttgart, Germany)</i></li>`,
			},
			"/popets/2026/popets-2026-0002.php": {
				status: 200,
				body: `<html><head><meta name="citation_title" content="Gaze3P"></head><body>
<p><b>DOI:</b> <a href="https://doi.org/10.56553/popets-2026-0002">https://doi.org/10.56553/popets-2026-0002</a></p></body></html>`,
			},
			"/works": { status: 200, body: crossrefAnswer(FACCT_CONTAINER) },
		},
		[],
		{
			extraProceedings:
				"- EMNLP 2026: https://aclanthology.org/volumes/2026.emnlp-main.bib\n",
		},
	);
	expect(written[1]?.map((entry) => entry.camera_ready)).toEqual([
		{
			url: "https://aclanthology.org/2026.emnlp-main.1/",
			venue: "EMNLP 2026",
			from: "https://aclanthology.org/volumes/2026.emnlp-main.bib",
			doi: "10.18653/v1/2026.emnlp-main.1",
		},
		{
			url: "https://petsymposium.org/popets/2026/popets-2026-0002.php",
			venue: "PETS 2026",
			from: "https://petsymposium.org/popets/2026/",
			doi: "10.56553/popets-2026-0002",
		},
		{
			url: "https://doi.org/10.1145/3805689.3806475",
			venue: "FAccT 2026",
			from: "https://api.crossref.org/works?filter=prefix:10.1145",
			doi: "10.1145/3805689.3806475",
		},
		PUBLISHED_RLHF,
	]);
});

test("A Crossref record from another proceedings than the line names is not a match", async () => {
	const { written } = await fill(
		[[], [{ ...COLLECTIVE_ACTION, venue: "FAccT 2026" }]],
		{
			"/works": {
				status: 200,
				body: crossrefAnswer("Proceedings of CHI 2026"),
			},
		},
	);
	expect(written[1]?.[0]?.camera_ready).toBeUndefined();
});

test("A paper of another conference or year is not matched, and a conference with no proceedings line is named", async () => {
	const { ran, written, requests } = await fill(
		[
			[],
			[
				rlhf("ICML 2025"),
				{ ...rlhf("NeurIPS 2026"), id: "arxiv:2601.00003" },
				paperEntry(
					5,
					"A Workshop Paper",
					"Ada Older",
					"NeurIPS 2026 Workshop (BiAlign)",
				),
			],
		],
		ICML_FILE,
		[],
		{ start: runScriptProcess },
	);
	expect(ran.code).toBe(0);
	expect(ran.stderr).toContain(
		"no proceedings line in interests.md for NeurIPS Workshop (BiAlign) 2026",
	);
	expect(written[1]?.map((entry) => entry.camera_ready)).toEqual([
		undefined,
		undefined,
		undefined,
	]);
	expect(requests).toEqual([]);
});

test("A paper that already has a published version keeps it", async () => {
	const kept = {
		...PUBLISHED_RLHF,
		url: "https://proceedings.mlr.press/v306/kept.html",
	};
	const { written, requests } = await fill(
		[[], [{ ...rlhf("ICML 2026"), camera_ready: kept }]],
		ICML_FILE,
	);
	expect(written[1]?.[0]?.camera_ready).toEqual(kept);
	expect(requests).toEqual([]);
});

test("security: a published version is recorded only as an https page on its proceedings' own site or doi.org", async () => {
	const { written } = await fill(
		[[], [paperEntry(6, "A Paper Linked Elsewhere", "Ben Away", "ICML 2026")]],
		ICML_FILE,
	);
	expect(written[1]?.[0]?.camera_ready).toBeUndefined();
});

test("A proceedings site that refuses is named, and its papers wait for the next check", async () => {
	const { ran, written } = await fill(
		[
			[],
			[
				paperEntry(
					4,
					"Gaze3P: Gaze-Based Prediction",
					"Mayar Elfares",
					"PETS 2026",
				),
				rlhf("ICML 2026"),
			],
		],
		{ ...ICML_FILE, "/popets/2026/": { status: 503, body: "" } },
	);
	expect(ran.code).toBe(0);
	expect(ran.stderr).toContain(
		"https://petsymposium.org/popets/2026/ not read: answered HTTP 503; its papers wait for the next check",
	);
	expect(written[1]?.[0]?.camera_ready).toBeUndefined();
	expect(written[1]?.[1]?.camera_ready).toBeDefined();
});

test("a proceedings file above 20 MiB is read up to the limit its source is given", async () => {
	const bibOf = (bytes: number) => `${"x".repeat(bytes)}\n${ICML_BIB}`;
	const asFile = (bytes: number) => ({
		"/v306/assets/bib/bibliography.bib": {
			status: 200,
			body: bibOf(bytes),
		},
	});
	const within = await fill(
		[[], [rlhf("ICML 2026")]],
		asFile(21 * 1024 * 1024),
	);
	expect(within.written[1]?.[0]?.camera_ready).toEqual(PUBLISHED_RLHF);
	const over = await fill(
		[[], [rlhf("ICML 2026")]],
		asFile(sourceLimit("ICML 2026")),
	);
	expect(over.written[1]?.[0]?.camera_ready).toBeUndefined();
	expect(over.ran.stderr).toContain(
		`not read: sent more than ${sourceLimit("ICML 2026")} bytes`,
	);
});
test("the run names the venue papers older than 8 weeks that still have no published version", async () => {
	const { ran } = await fill(
		[
			[
				paperEntry(1, "A Paper Not Yet Published", "Ada Older", "ICML 2026"),
				rlhf("ICML 2026"),
				paperEntry(3, "An Unnamed Venue Paper", "Ada Older"),
			],
			[
				paperEntry(4, "A Recent Paper", "Ada Older", "ICML 2026"),
				paperEntry(5, "A Paper Not Yet Published", "Ada Older"),
			],
		],
		ICML_FILE,
		["--all"],
		{ dates: ["2026-09-28", TODAY] },
	);
	const named = ran.stdout
		.split("\n")
		.filter((line) => line.startsWith("no published version"));
	expect(named).toEqual([
		"no published version after 8 weeks: arxiv:2601.00001 (ICML 2026)",
	]);
});
test("a non-JSON Crossref body or malformed listing link is skipped without losing matches from other proceedings files", async () => {
	const listing =
		'<a title="paper title" href="http://[bad">Broken</a><span class="paper-authors">Ada Older</span>';
	const popets =
		'<li><b><a href="http://[bad/paper.php">Broken</a></b><i>Ada Older</i></li>';
	const { ran, written } = await fill(
		[[], [rlhf()]],
		{
			...ICML_FILE,
			"/works": { status: 200, body: "<html>502 Bad Gateway</html>" },
			"/popets/2026/": { status: 200, body: popets },
			"/paper_files/paper/2026": { status: 200, body: listing },
		},
		[],
		{
			extraProceedings:
				"- NeurIPS 2026: https://proceedings.neurips.cc/paper_files/paper/2026\n",
		},
	);
	expect(ran.code).toBe(0);
	expect(written[1]?.[0]?.camera_ready).toEqual(PUBLISHED_RLHF);
});
