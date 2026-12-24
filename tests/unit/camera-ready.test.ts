import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test } from "vitest";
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

function paperEntry(n: number, title: string, author: string, venue: string) {
	return {
		id: `arxiv:2601.0000${n}`,
		type: "paper",
		title: title,
		authors: [author],
		url: `https://arxiv.org/abs/2601.0000${n}`,
		venue: venue,
	};
}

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
	options: { extraProceedings?: string; dates?: string[] } = {},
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
	const ran = await runScript(SCRIPT, [file, ...args], {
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

test("A PMLR BibTeX volume is read into each paper's title, first author and page", () => {
	const bib = `@Proceedings{ICML2026,
  title =     {Proceedings of the 43rd International Conference on Machine Learning},
  volume =    306
}

@InProceedings{pmlr-v306-shapira26a,
  title = 	 {How {RLHF} Amplifies Sycophancy},
  author =       {Shapira, Itai and Benade, Gerdus and Procaccia, Ariel D.},
  pdf = 	 {https://raw.githubusercontent.com/mlresearch/v306/main/assets/shapira26a/shapira26a.pdf},
  url = 	 {https://proceedings.mlr.press/v306/shapira26a.html}
}
`;
	expect(
		readProceedings(
			"pmlr-bib",
			bib,
			"https://proceedings.mlr.press/v306/x.bib",
		),
	).toEqual([
		{
			title: "How RLHF Amplifies Sycophancy",
			authors: ["Itai Shapira", "Gerdus Benade", "Ariel D. Procaccia"],
			url: "https://proceedings.mlr.press/v306/shapira26a.html",
		},
	]);
});

test("An ACL Anthology BibTeX volume is read into each paper's title, first author and page", () => {
	const bib = `@proceedings{acl-2026-long,
    title = "Proceedings of the 64th Annual Meeting",
    url = "https://aclanthology.org/2026.acl-long.0/"
}
@inproceedings{ilic-etal-2026-powerful,
    title = "Powerful Training-Free Membership Inference Against Fine-Tuned Autoregressive Language Models",
    author = "Ili{\\'c}, David  and
      Stanojevi{\\'c}, David",
    url = "https://aclanthology.org/2026.acl-long.640/",
}
`;
	expect(
		readProceedings(
			"anthology-bib",
			bib,
			"https://aclanthology.org/volumes/x.bib",
		),
	).toEqual([
		{
			title:
				"Powerful Training-Free Membership Inference Against Fine-Tuned Autoregressive Language Models",
			authors: ["David Ilic", "David Stanojevic"],
			url: "https://aclanthology.org/2026.acl-long.640/",
		},
	]);
});

test("A proceedings.neurips.cc, proceedings.iclr.cc or proceedings.colm.cc listing is read into each paper's title, authors and page", () => {
	const page = `<ul><li class="conference" data-track="conference">
    <div class="paper-content">
        <a title="paper title" href="/paper_files/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html">Attention is All you Need</a>
        <span class="paper-authors">Ashish Vaswani, Noam Shazeer, Niki Parmar</span>
    </div></li></ul>`;
	expect(
		readProceedings(
			"proceedings-listing",
			page,
			"https://proceedings.neurips.cc/paper_files/paper/2017",
		),
	).toEqual([
		{
			title: "Attention is All you Need",
			authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
			url: "https://proceedings.neurips.cc/paper_files/paper/2017/hash/3f5ee243547dee91fbd053c1c4a845aa-Abstract.html",
		},
	]);
});

test("A PoPETs volume index is read into each paper's title, first author and page", () => {
	const page = `<li><b><a href="popets-2026-0001.pdf">Editors&#x27; Introduction</a></b><br />
<li><b><a href="../2026/popets-2026-0002.php">Gaze3P: Gaze-Based Prediction of User-Perceived Privacy</a></b>
    [<a href="popets-2026-0002.pdf">PDF</a>]<br />
    <i>Mayar Elfares (University of Stuttgart, Germany), Ralf Küsters (University of Stuttgart, Germany)</i></li>`;
	expect(
		readProceedings(
			"popets-index",
			page,
			"https://petsymposium.org/popets/2026/",
		),
	).toEqual([
		{
			title: "Gaze3P: Gaze-Based Prediction of User-Perceived Privacy",
			authors: ["Mayar Elfares", "Ralf Küsters"],
			url: "https://petsymposium.org/popets/2026/popets-2026-0002.php",
		},
	]);
});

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

test("AAAI's OAI-PMH records for AIES are read into each paper's title, first author and page", () => {
	const xml = `<ListRecords><record><header><identifier>oai:ojs.aaai.org:article/43325</identifier></header>
<metadata><oai_dc:dc>
	<dc:title xml:lang="en-US">Rules or Character? Scaling Laws for AI Safety Design (Extended Abstract)</dc:title>
	<dc:creator>Lauscher, Anne</dc:creator>
	<dc:creator>A Pranav,  </dc:creator>
	<dc:identifier>https://ojs.aaai.org/index.php/AIES/article/view/43325</dc:identifier>
	<dc:identifier>10.1609/aies.v9i1.43325</dc:identifier>
</oai_dc:dc></metadata></record></ListRecords>`;
	expect(
		readProceedings("oai-pmh", xml, "https://ojs.aaai.org/index.php/AIES/oai"),
	).toEqual([
		{
			title:
				"Rules or Character? Scaling Laws for AI Safety Design (Extended Abstract)",
			authors: ["Anne Lauscher", "A Pranav"],
			url: "https://ojs.aaai.org/index.php/AIES/article/view/43325",
		},
	]);
});
test("A FAccT paper's published version is the Crossref record in the FAccT proceedings with the same title and first author", async () => {
	const facct = paperEntry(
		2,
		"Crowding Out the Noise: Algorithmic Collective Action Under Differential Privacy",
		"Rushabh Solanki",
		"FAccT 2026",
	);
	const inFacct = await fill([[], [facct]], {
		"/works": { status: 200, body: crossrefAnswer(FACCT_CONTAINER) },
	});
	expect(inFacct.written[1]?.[0]?.camera_ready).toEqual({
		url: "https://doi.org/10.1145/3805689.3806475",
		venue: "FAccT 2026",
		from: "https://api.crossref.org/works?filter=prefix:10.1145",
		doi: "10.1145/3805689.3806475",
	});
	const elsewhere = await fill([[], [facct]], {
		"/works": { status: 200, body: crossrefAnswer("Proceedings of CHI 2026") },
	});
	expect(elsewhere.written[1]?.[0]?.camera_ready).toBeUndefined();
});
const LISTED = [
	{
		title: "Attention is All you Need",
		authors: ["Ashish Vaswani", "Noam Shazeer"],
		url: "https://proceedings.neurips.cc/attention.html",
	},
	{
		title: "Small Transformers Don’t Need LayerNorm at Inference Time",
		authors: ["Luca Baroni", "Galvin Khara"],
		url: "https://proceedings.iclr.cc/layernorm.html",
	},
	{
		title: "Expert Evaluation and the Limits of Human Feedback",
		authors: ["Kiana Jafari Meimandi", "Paul Rust"],
		url: "https://doi.org/10.1145/3805689.3812332",
	},
];

test("A paper matches its published version by its normalised title and its first author's surname", () => {
	expect(
		matchPublished(
			{ title: "Attention Is All You Need", authors: ["Ashish Vaswani"] },
			LISTED,
		)?.url,
	).toBe("https://proceedings.neurips.cc/attention.html");
	expect(
		matchPublished(
			{
				title: "Expert Evaluation and the Limits of Human Feedback",
				authors: ["Kiana Jafari"],
			},
			LISTED,
		)?.url,
	).toBe("https://doi.org/10.1145/3805689.3812332");
});

test("A camera-ready title with small edits matches when most of its words and its first two surnames agree", () => {
	const paper = {
		title: "Transformers Don't Need LayerNorm at Inference Time",
		authors: ["Luca Baroni", "Galvin Khara", "Joel Schaeffer"],
	};
	expect(matchPublished(paper, LISTED)?.url).toBe(
		"https://proceedings.iclr.cc/layernorm.html",
	);
	expect(
		matchPublished(
			{ ...paper, authors: ["Luca Baroni", "Someone Else"] },
			LISTED,
		),
	).toBeNull();
});

test("Two papers with the same title but different first authors do not match", () => {
	expect(
		matchPublished(
			{ title: "Attention Is All You Need", authors: ["Yann LeCun"] },
			LISTED,
		),
	).toBeNull();
});

test("BibTeX parsing handles nested braces, quoted fields, accents, and collapsed whitespace", () => {
	const bib = `@InProceedings{nested-2026,
  title = {A {Deep {Neural}} Study of {M{\\"u}ller}
    and {Ili{\\'c}} Networks},
  author = {M{\\"u}ller, Hans and Garc{\\'i}a, Mar{\\'i}a and \\~nunez, Jos{\\'e}},
  url = "https://proceedings.mlr.press/v306/nested26a.html",
  doi = {10.1000/nested.2026}
}
`;
	expect(
		readProceedings(
			"pmlr-bib",
			bib,
			"https://proceedings.mlr.press/v306/x.bib",
		),
	).toEqual([
		{
			title: "A Deep Neural Study of Muller and Ilic Networks",
			authors: ["Hans Muller", "Maria Garcia", "Jose nunez"],
			url: "https://proceedings.mlr.press/v306/nested26a.html",
			doi: "10.1000/nested.2026",
		},
	]);
});

test("Indexed matching preserves first-match order, exact-before-fuzzy priority, and author edge cases", () => {
	const entries = [
		{
			title: "Small Transformers Don't Need LayerNorm at Inference Time",
			authors: ["Luca Baroni", "Galvin Khara"],
			url: "https://proceedings.iclr.cc/fuzzy-first.html",
		},
		{
			title: "Transformers Don't Need LayerNorm at Inference Time",
			authors: ["Luca Baroni", "Other Author"],
			url: "https://proceedings.iclr.cc/exact-second.html",
		},
		{
			title: "Transformers Don't Need LayerNorm at Inference Time",
			authors: ["Luca Baroni", "Galvin Khara"],
			url: "https://proceedings.iclr.cc/exact-third.html",
		},
		{
			title:
				"Adaptive Routing in Large Sparse Mixture of Experts Language Models",
			authors: ["Ada Lovelace", "Grace Hopper"],
			url: "https://proceedings.iclr.cc/sparse-first.html",
		},
		{
			title:
				"Adaptive Routing in Large Sparse Mixture of Experts Language Architectures",
			authors: ["Ada Lovelace", "Grace Hopper"],
			url: "https://proceedings.iclr.cc/sparse-second.html",
		},
		{
			title: "Position:",
			authors: ["Ada Lovelace"],
			url: "https://proceedings.iclr.cc/empty-words.html",
		},
	];
	const index = buildPublishedIndex(entries);

	// Exact match beats earlier fuzzy match, and first exact match wins.
	expect(
		matchPublished(
			{
				title: "Transformers Don't Need LayerNorm at Inference Time",
				authors: ["Luca Baroni", "Galvin Khara"],
			},
			index,
		)?.url,
	).toBe("https://proceedings.iclr.cc/exact-second.html");

	// First fuzzy match wins in original array order.
	expect(
		matchPublished(
			{
				title:
					"Adaptive Routing in Large Sparse Mixture of Experts Language Systems",
				authors: ["Ada Lovelace", "Grace Hopper"],
			},
			index,
		)?.url,
	).toBe("https://proceedings.iclr.cc/sparse-first.html");

	// Empty or non-letter authors never match; non-letter second author blocks fuzzy only.
	expect(
		matchPublished(
			{
				title: "Transformers Don't Need LayerNorm at Inference Time",
				authors: [],
			},
			index,
		),
	).toBeNull();
	expect(
		matchPublished(
			{
				title: "Transformers Don't Need LayerNorm at Inference Time",
				authors: ["12345"],
			},
			index,
		),
	).toBeNull();
	expect(
		matchPublished(
			{
				title: "Transformers Don't Need LayerNorm at Inference Time",
				authors: ["Luca Baroni", "12345"],
			},
			index,
		)?.url,
	).toBe("https://proceedings.iclr.cc/exact-second.html");
	expect(
		matchPublished(
			{
				title:
					"Adaptive Routing in Large Sparse Mixture of Experts Language Systems",
				authors: ["Ada Lovelace", "12345"],
			},
			index,
		),
	).toBeNull();

	// Empty matchWords never fuzzy-matches.
	expect(
		matchPublished({ title: "Vision:", authors: ["Ada Lovelace"] }, index),
	).toBeNull();
});

test("Parsing and matching 3,000 synthetic BibTeX entries finds each of 134 listed papers and no unlisted one", () => {
	const count = 3000;
	const targetCount = 200;
	const blocks: string[] = [];
	for (let i = 0; i < count; i += 1) {
		blocks.push(`@InProceedings{pmlr-v306-author${i}a,
  title = {Scaling {Neural} Representation Learning for Structured Benchmarks Part ${i} with {Adaptive} Routing},
  author = {Smith${i}, Alice and Jones${i % 150}, Bob and M{\\"u}ller${i % 75}, Clara},
  url = {https://proceedings.mlr.press/v306/author${i}a.html},
  doi = {10.1000/v306.${i}}
}`);
	}
	const bib = blocks.join("\n");
	const papers = readProceedings(
		"pmlr-bib",
		bib,
		"https://proceedings.mlr.press/v306/x.bib",
	);
	const index = buildPublishedIndex(papers);
	let matched = 0;
	for (let j = 0; j < targetCount; j += 1) {
		if (j % 3 === 0) {
			const expected = papers[(j * 13) % count];
			if (expected === undefined) throw new Error("missing synthetic paper");
			const found = matchPublished(
				{ title: expected.title, authors: expected.authors },
				index,
			);
			expect(found?.url).toBe(expected.url);
			matched += 1;
		} else if (j % 3 === 1) {
			const expected = papers[(j * 11) % count];
			if (expected === undefined) throw new Error("missing synthetic paper");
			const found = matchPublished(
				{
					title: expected.title.replace("Part ", "Section "),
					authors: expected.authors,
				},
				index,
			);
			expect(found?.url).toBe(expected.url);
			matched += 1;
		} else {
			const found = matchPublished(
				{
					title: `Unrelated Synthetic Paper Title Number ${j} Without Match`,
					authors: [`Nobody${j} Missing`, `Other${j} Author`],
				},
				index,
			);
			expect(found).toBeNull();
		}
	}
	expect(papers).toHaveLength(count);
	expect(matched).toBe(134);
});
test("Only papers whose venue names the proceedings' conference and year are matched against them", async () => {
	const { written } = await fill(
		[
			[],
			[
				paperEntry(
					1,
					"How RLHF Amplifies Sycophancy",
					"Itai Shapira",
					"ICML 2025",
				),
				paperEntry(
					2,
					"How RLHF Amplifies Sycophancy",
					"Itai Shapira",
					"NeurIPS 2026",
				),
			],
		],
		ICML_FILE,
	);
	expect(written[1]?.map((entry) => entry.camera_ready)).toEqual([
		undefined,
		undefined,
	]);
});
test("The morning run fills the published version of today's papers that have a venue", async () => {
	const { ran, written } = await fill(
		[
			[paperEntry(1, "An Older Paper", "Ada Older", "ICML 2026")],
			[
				paperEntry(
					2,
					"How RLHF Amplifies Sycophancy",
					"Itai Shapira",
					"ICML 2026",
				),
				{
					...paperEntry(3, "No Venue Here", "Ada Older", "ICML 2026"),
					venue: undefined,
				},
			],
		],
		ICML_FILE,
	);
	expect(ran.code, ran.stderr).toBe(0);
	expect(written[1]?.[0]?.camera_ready).toEqual({
		url: "https://proceedings.mlr.press/v306/shapira26a.html",
		venue: "ICML 2026",
		from: PMLR,
	});
	expect(written[1]?.[1]?.camera_ready).toBeUndefined();
	expect(written[0]?.[0]?.camera_ready).toBeUndefined();
});
test("The weekly check fills every paper with a venue and no published version yet", async () => {
	const { written } = await fill(
		[
			[paperEntry(1, "An Older Paper", "Ada Older", "ICML 2026")],
			[
				paperEntry(
					2,
					"How RLHF Amplifies Sycophancy",
					"Itai Shapira",
					"ICML 2026",
				),
			],
		],
		ICML_FILE,
		["--all"],
	);
	expect(written.map((line) => line[0]?.camera_ready)).toMatchObject([
		{ url: "https://proceedings.mlr.press/v306/old26a.html" },
		{ url: "https://proceedings.mlr.press/v306/shapira26a.html" },
	]);
});
test("A paper that already has a published version keeps it", async () => {
	const kept = {
		url: "https://proceedings.mlr.press/v306/kept.html",
		venue: "ICML 2026",
		from: PMLR,
	};
	const { written, requests } = await fill(
		[
			[],
			[
				{
					...paperEntry(
						2,
						"How RLHF Amplifies Sycophancy",
						"Itai Shapira",
						"ICML 2026",
					),
					camera_ready: kept,
				},
			],
		],
		ICML_FILE,
	);
	expect(written[1]?.[0]?.camera_ready).toEqual(kept);
	expect(requests).toEqual([]);
});
test("Each proceedings file is fetched once per run, however many papers it fills", async () => {
	const { written, requests } = await fill(
		[
			[paperEntry(1, "An Older Paper", "Ada Older", "ICML 2026")],
			[
				paperEntry(
					2,
					"How RLHF Amplifies Sycophancy",
					"Itai Shapira",
					"ICML 2026",
				),
			],
		],
		ICML_FILE,
		["--all"],
	);
	expect(written.flat().filter((entry) => entry.camera_ready)).toHaveLength(2);
	expect(requests).toEqual(["/v306/assets/bib/bibliography.bib"]);
});
test("A proceedings site that refuses or times out is named, and its papers wait for the next check", async () => {
	const pets = paperEntry(
		4,
		"Gaze3P: Gaze-Based Prediction",
		"Mayar Elfares",
		"PETS 2026",
	);
	const icml = paperEntry(
		2,
		"How RLHF Amplifies Sycophancy",
		"Itai Shapira",
		"ICML 2026",
	);
	const { ran, written } = await fill([[], [pets, icml]], {
		...ICML_FILE,
		"/popets/2026/": { status: 503, body: "" },
	});
	expect(ran.code).toBe(0);
	expect(ran.stderr).toContain(
		"https://petsymposium.org/popets/2026/ not read: answered HTTP 503; its papers wait for the next check",
	);
	expect(written[1]?.[0]?.camera_ready).toBeUndefined();
	expect(written[1]?.[1]?.camera_ready).toBeDefined();
});
test("A conference with no proceedings line is skipped and named", async () => {
	const { ran, written, requests } = await fill(
		[
			[],
			[
				paperEntry(
					5,
					"A Workshop Paper",
					"Ada Older",
					"NeurIPS 2026 Workshop (BiAlign)",
				),
			],
		],
		ICML_FILE,
	);
	expect(ran.code).toBe(0);
	expect(ran.stderr).toContain(
		"no proceedings line in interests.md for NeurIPS Workshop (BiAlign) 2026",
	);
	expect(written[1]?.[0]?.camera_ready).toBeUndefined();
	expect(requests).toEqual([]);
});
test("security: a published version is recorded only as an https page on its proceedings' own site or doi.org", async () => {
	const { written } = await fill(
		[[], [paperEntry(6, "A Paper Linked Elsewhere", "Ben Away", "ICML 2026")]],
		ICML_FILE,
	);
	expect(written[1]?.[0]?.camera_ready).toBeUndefined();
});

describe("every new paper, venue or not", () => {
	const solanki = (n: number) => ({
		...paperEntry(
			n,
			"Crowding Out the Noise: Algorithmic Collective Action Under Differential Privacy",
			"Rushabh Solanki",
			"",
		),
		venue: undefined,
	});
	const shapira = (n: number, title = "How RLHF Amplifies Sycophancy") => ({
		...paperEntry(n, title, "Itai Shapira", ""),
		venue: undefined,
	});
	const FACCT_AND_ICML = {
		...ICML_FILE,
		"/works": { status: 200, body: crossrefAnswer(FACCT_CONTAINER) },
	};

	test("a paper with no venue is matched against every proceedings file interests.md lists", async () => {
		const { written, requests } = await fill(
			[[], [shapira(1), solanki(2)]],
			FACCT_AND_ICML,
		);
		expect(written[1]?.[0]?.camera_ready).toMatchObject({
			url: "https://proceedings.mlr.press/v306/shapira26a.html",
			venue: "ICML 2026",
			from: PMLR,
		});
		expect(written[1]?.[1]?.camera_ready).toMatchObject({
			url: "https://doi.org/10.1145/3805689.3806475",
			venue: "FAccT 2026",
		});
		expect(requests).toContain("/popets/2026/");
	});

	test("a match needs the same normalised title and the same first author's surname", async () => {
		const { written } = await fill(
			[[], [shapira(1, "how RLHF amplifies sycophancy!")]],
			ICML_FILE,
		);
		expect(written[1]?.[0]?.camera_ready).toMatchObject({
			url: "https://proceedings.mlr.press/v306/shapira26a.html",
		});
		const other = await fill(
			[[], [shapira(1, "How RLHF Amplifies Flattery")]],
			ICML_FILE,
		);
		expect(other.written[1]?.[0]?.camera_ready).toBeUndefined();
	});

	test("a paper whose title matches but whose first author differs is not linked", async () => {
		const { written } = await fill(
			[
				[],
				[
					{
						...shapira(1),
						authors: ["Yann LeCun"],
					},
				],
			],
			ICML_FILE,
		);
		expect(written[1]?.[0]?.camera_ready).toBeUndefined();
	});

	test("camera_ready holds the DOI the proceedings record gives, from the ACL Anthology, PoPETs or Crossref", async () => {
		const aclBib = `@inproceedings{han-etal-2026-deepsea,
    title = "{D}eep{SEA}: A Multilingual Evaluation Benchmark",
    author = "Han, Jiuzhou  and
      Cohn, Trevor",
    url = "https://aclanthology.org/2026.emnlp-main.1/",
    doi = "10.18653/v1/2026.emnlp-main.1",
}
`;
		const popetsIndex = `<li><b><a href="../2026/popets-2026-0002.php">Gaze3P: Gaze-Based Prediction of User-Perceived Privacy</a></b>
    [<a href="popets-2026-0002.pdf">PDF</a>]<br />
    <i>Mayar Elfares (University of Stuttgart, Germany)</i></li>`;
		const popetsPage = `<html><head><meta name="citation_title" content="Gaze3P"></head><body>
<p><b>DOI:</b> <a href="https://doi.org/10.56553/popets-2026-0002">https://doi.org/10.56553/popets-2026-0002</a></p></body></html>`;
		const { written } = await fill(
			[
				[],
				[
					{
						...paperEntry(
							1,
							"DeepSEA: A Multilingual Evaluation Benchmark",
							"Jiuzhou Han",
							"",
						),
						venue: undefined,
					},
					{
						...paperEntry(
							2,
							"Gaze3P: Gaze-Based Prediction of User-Perceived Privacy",
							"Mayar Elfares",
							"",
						),
						venue: undefined,
					},
					solanki(3),
				],
			],
			{
				"/volumes/2026.emnlp-main.bib": { status: 200, body: aclBib },
				"/popets/2026/": { status: 200, body: popetsIndex },
				"/popets/2026/popets-2026-0002.php": {
					status: 200,
					body: popetsPage,
				},
				"/works": { status: 200, body: crossrefAnswer(FACCT_CONTAINER) },
			},
			[],
			{
				extraProceedings:
					"- EMNLP 2026: https://aclanthology.org/volumes/2026.emnlp-main.bib\n",
			},
		);
		expect(written[1]?.map((entry) => entry.camera_ready)).toMatchObject([
			{ venue: "EMNLP 2026", doi: "10.18653/v1/2026.emnlp-main.1" },
			{ venue: "PETS 2026", doi: "10.56553/popets-2026-0002" },
			{ venue: "FAccT 2026", doi: "10.1145/3805689.3806475" },
		]);
	});

	test("a PMLR record with no DOI leaves camera_ready without one", async () => {
		const { written } = await fill([[], [shapira(1)]], ICML_FILE);
		expect(written[1]?.[0]?.camera_ready).toBeDefined();
		expect(written[1]?.[0]?.camera_ready).not.toHaveProperty("doi");
	});
	test("a proceedings file above 20 MiB is read up to the limit its source is given", async () => {
		const shapira = paperEntry(
			2,
			"How RLHF Amplifies Sycophancy",
			"Itai Shapira",
			"ICML 2026",
		);
		const bibOf = (bytes: number) => `${"x".repeat(bytes)}\n${ICML_BIB}`;
		const asFile = (bytes: number) => ({
			"/v306/assets/bib/bibliography.bib": {
				status: 200,
				body: bibOf(bytes),
			},
		});
		const within = await fill([[], [shapira]], asFile(21 * 1024 * 1024));
		expect(within.written[1]?.[0]?.camera_ready).toMatchObject({
			url: "https://proceedings.mlr.press/v306/shapira26a.html",
		});
		const over = await fill([[], [shapira]], asFile(sourceLimit("ICML 2026")));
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
					paperEntry(
						2,
						"How RLHF Amplifies Sycophancy",
						"Itai Shapira",
						"ICML 2026",
					),
					{
						...paperEntry(3, "An Unnamed Venue Paper", "Ada Older", ""),
						venue: undefined,
					},
				],
				[
					paperEntry(4, "A Recent Paper", "Ada Older", "ICML 2026"),
					{
						...paperEntry(5, "A Paper Not Yet Published", "Ada Older", ""),
						venue: undefined,
					},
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
});

test("a non-JSON Crossref body or malformed listing link is skipped without losing matches from other proceedings files", async () => {
	const shapira = {
		...paperEntry(1, "How RLHF Amplifies Sycophancy", "Itai Shapira", ""),
		venue: undefined,
	};
	const listing =
		'<a title="paper title" href="http://[bad">Broken</a><span class="paper-authors">Ada Older</span>';
	const popets =
		'<li><b><a href="http://[bad/paper.php">Broken</a></b><i>Ada Older</i></li>';
	const { ran, written } = await fill(
		[[], [shapira]],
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
	expect(written[1]?.[0]?.camera_ready).toEqual({
		url: "https://proceedings.mlr.press/v306/shapira26a.html",
		venue: "ICML 2026",
		from: PMLR,
	});
});
