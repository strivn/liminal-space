import { expect, test } from "vitest";
import {
	checkText,
	missingDays,
	statusText,
} from "../../scripts/digests/digests.ts";
import { isUsableDescription } from "../../scripts/scout/usable-description.ts";
import {
	entryProblems,
	FIELD_CAPS,
	MAX_AUTHORS,
	MAX_LINKS,
} from "../../shared/entry-checks.ts";
import type { JsonObject } from "../../shared/narrow.ts";
import {
	cutAtWord,
	hasControlCharacter,
	normalizeUrl,
	withoutControlCharacters,
} from "../../shared/text.ts";
import {
	arxivPaper,
	digestLine,
	digestText,
	newsStory,
} from "../support/entries.ts";

const REPORT_URL = "https://example.com/news/9/report.pdf";

function news(fields: JsonObject = {}): JsonObject {
	return newsStory(9, {
		links: [{ label: "Full report", url: REPORT_URL }],
		description:
			"Forty ocean buoys now report Java Sea temperatures every ten minutes.",
		...fields,
	});
}

function newsAt(url: string, fields: JsonObject = {}) {
	return news({ id: `url:${url}`, url: url, ...fields });
}

function paper(n: number, fields: JsonObject = {}): JsonObject {
	return arxivPaper(`2601.${String(n).padStart(5, "0")}`, {
		title: `Fixture paper ${n}`,
		published: "2026-01-02",
		...fields,
	});
}

// No problems means accepted
type Case = [what: string, entry: JsonObject, ...problems: string[]];

function expectProblems(mode: "add" | "check", cases: Case[]) {
	for (const [what, entry, ...problems] of cases) {
		expect(entryProblems(entry, mode), `${mode}: ${what}`).toEqual(problems);
	}
}

function expectPaperProblems(
	field: string,
	cases: [value: unknown, ...problems: string[]][],
) {
	for (const [value, ...problems] of cases) {
		expect(
			entryProblems(paper(1, { [field]: value }), "check"),
			`${field}: ${JSON.stringify(value)}`,
		).toEqual(problems);
	}
}

const NOT_A_DAY = "published must be YYYY-MM-DD";
const NO_NAMES = "authors must be a list of names";
const NO_LIST = "links must be a list";
const HALF_A_LINK = "every link needs a label and a url";
const THIRD_FIELD = 'a link holds only "label" and "url"';
const LINK_ADDRESS = "a link's url must be http or https";
const WRONG_TYPE = "type must be news, article or report";
const URL_ADDRESS = "url must be http or https";
const LINK_WITH_ID = {
	label: "Paper",
	url: "https://arxiv.org/abs/2507.11473",
	id: "arxiv:2507.11473",
};

// Entries

test("A news, article or report entry that follows the schema is accepted, its optional fields left out or empty", () => {
	expectProblems("add", [
		["news", news()],
		["an article", news({ type: "article" })],
		["a report", news({ type: "report" })],
		[
			"http addresses",
			newsAt("http://example.com/news/9", {
				links: [{ label: "Data", url: "http://example.com/news/9/data" }],
			}),
		],
		[
			"no optional field",
			news({
				id: undefined,
				authors: undefined,
				links: undefined,
				description: undefined,
			}),
		],
		["empty lists", news({ authors: [], links: [] })],
	]);
});

test("A news entry that breaks the schema is refused, with every broken rule named", () => {
	expectProblems("add", [
		["a time", news({ published: "2026-10-03T19:27:17Z" }), NOT_A_DAY],
		["no leading zero", news({ published: "2026-10-4" }), NOT_A_DAY],
		["a word for a day", news({ published: "yesterday" }), NOT_A_DAY],
		[
			"30 February",
			news({ published: "2026-02-30" }),
			"published is not a real date",
		],
		[
			"a 13th month",
			news({ published: "2026-13-01" }),
			"published is not a real date",
		],
		["no day", news({ published: undefined }), "published is missing"],
		["no title", news({ title: undefined }), "title is missing"],
		["a blank title", news({ title: "   " }), "title is missing"],
		["no source", news({ source: undefined }), "source is missing"],
		["an empty source", news({ source: "" }), "source is missing"],
		["no type", news({ type: undefined }), WRONG_TYPE],
		["another type", news({ type: "blog" }), WRONG_TYPE],
		[
			"a paper",
			news({ type: "paper" }),
			"papers come from scripts/scout/arxiv/arxiv.ts",
		],
		["an empty name", news({ authors: ["Ada Example", ""] }), NO_NAMES],
		["a number as a name", news({ authors: ["Ada Example", 7] }), NO_NAMES],
		[
			"a link without a label",
			news({ links: [{ url: REPORT_URL }] }),
			HALF_A_LINK,
		],
		["a link without a url", news({ links: [{ label: "PDF" }] }), HALF_A_LINK],
		["a link with a third field", news({ links: [LINK_WITH_ID] }), THIRD_FIELD],
		[
			"a javascript: link",
			news({ links: [{ label: "Demo", url: "javascript:alert(1)" }] }),
			LINK_ADDRESS,
		],
		[
			"a paper's field",
			news({ abstract: "An abstract." }),
			'"abstract" is not in the schema',
		],
		[
			"a description that is a number",
			news({ description: 42 }),
			"description must be text",
		],
		[
			"another entry's id",
			news({ id: "url:https://example.com/news/2" }),
			"id doesn't match the url",
		],
		["no url", news({ id: undefined, url: undefined }), "url is missing"],
		["an ftp url", newsAt("ftp://example.com/news/1"), URL_ADDRESS],
		["a url with a space", newsAt("https://example.com/news 1"), URL_ADDRESS],
		[
			"a url with a line break",
			newsAt("https://example.com/news/1\nx"),
			URL_ADDRESS,
		],
		[
			"three broken rules",
			news({ title: " ", source: "", published: "2026-10-4" }),
			"title is missing",
			NOT_A_DAY,
			"source is missing",
		],
	]);
});

test("A stored news entry follows the same rules, and must have its id", () => {
	expectProblems("check", [
		["news", news()],
		["no id", news({ id: undefined }), "id is missing"],
		[
			"a field outside the schema",
			news({ summary: "A summary." }),
			'"summary" is not in the schema',
		],
		[
			"an HTTP date",
			news({ published: "Sat, 03 Oct 2026 19:27:17 GMT" }),
			NOT_A_DAY,
		],
		["authors as text", news({ authors: "Ada Example" }), NO_NAMES],
		[
			"links as one object",
			news({ links: { label: "PDF", url: REPORT_URL } }),
			NO_LIST,
		],
		["a link with a third field", news({ links: [LINK_WITH_ID] }), THIRD_FIELD],
	]);
});

test("A stored paper may lack its day, address and links, and is refused for a missing or malformed field", () => {
	const figure = { src: "https://arxiv.org/html/2601.00001v1/x1.png" };
	expectProblems("check", [
		[
			"every field",
			paper(1, {
				category: "cs.AI",
				venue: "FAccT 2026",
				venue_source: "https://facctconference.org/2026/acceptedpapers",
				pick: "surprise",
				pick_source: "http://example.com/story",
				journal_ref: "Proc. Fixture Conf. 2026",
				comment: "12 pages, 3 figures",
				figure: {
					...figure,
					caption: "Figure 1: A plot.",
					from: "https://arxiv.org/html/2601.00001v1",
				},
			}),
		],
		[
			"no day, address or links",
			paper(1, { published: undefined, url: undefined, links: undefined }),
		],
		["no title", paper(1, { title: undefined }), "title is missing"],
		["a blank title", paper(1, { title: "  " }), "title is missing"],
		["no id", paper(1, { id: undefined }), "id is missing"],
		["no leading zero", paper(1, { published: "2026-1-02" }), NOT_A_DAY],
		["30 February", paper(1, { published: "2026-02-30" }), NOT_A_DAY],
		["authors as text", paper(1, { authors: "Ada Example" }), NO_NAMES],
		["links as one object", paper(1, { links: { label: "PDF" } }), NO_LIST],
		[
			"a link without a url",
			paper(1, { links: [{ label: "PDF" }] }),
			HALF_A_LINK,
		],
		[
			"a link with a third field",
			paper(1, { links: [LINK_WITH_ID] }),
			THIRD_FIELD,
		],
	]);
});

test("A stored paper's id starts with arxiv:, doi: or url:", () => {
	const refused = "id must start with arxiv:, doi: or url:";
	expectPaperProblems("id", [
		["arxiv:2601.00001"],
		["doi:10.1000/x"],
		["url:https://a.org/p"],
		["2601.00001", refused],
		["ftp:2601.00001", refused],
		["ARXIV:2601.00001", refused],
		["x", refused],
	]);
});

test("security: every address field of a stored paper must be an http or https address, and its figure must come from arXiv", () => {
	const src = "https://arxiv.org/html/2601.00001v1/x1.png";
	const notArxiv = "figure.src must start with https://arxiv.org/html/";
	expectPaperProblems("url", [
		["javascript:alert(1)", URL_ADDRESS],
		["ftp://example.com/paper.pdf", URL_ADDRESS],
		["https://arxiv.org/abs/2601 00001", URL_ADDRESS],
		[42, URL_ADDRESS],
	]);
	expectPaperProblems("links", [
		[[{ label: "PDF", url: "data:text/html,x" }], LINK_ADDRESS],
	]);
	expectPaperProblems("venue_source", [
		["file:///etc/x", "venue_source must be http or https"],
	]);
	expectPaperProblems("pick_source", [
		["javascript:void(0)", "pick_source must be http or https"],
	]);
	expectPaperProblems("figure", [
		[
			{ src: src, from: "file:///tmp/page.html" },
			"figure.from must be http or https",
		],
		[{ src: "https://example.com/x.png" }, notArxiv],
		[{ src: src.replace("https:", "http:") }, notArxiv],
		[{ src: "https://arxiv.org.example.com/html/x.png" }, notArxiv],
		[{ src: "figures/2601.00001.png" }, notArxiv],
		[src, "figure must hold a src and where it is from"],
	]);
});

test("security: a control character in a title, a source or a name is refused on add and in a stored paper, and left alone in a stored news entry", () => {
	const cases: [JsonObject, string][] = [
		[{ title: "Fixture\npapers today: 9" }, "title holds a control character"],
		[{ title: "Fixture\u001b[2Jstory" }, "title holds a control character"],
		[
			{ title: "Fixture\u0085papers today: 9" },
			"title holds a control character",
		],
		[{ source: "Fixture\tTimes" }, "source holds a control character"],
		[
			{ authors: ["Ada Example", "Bo\rSample"] },
			"an author's name holds a control character",
		],
	];
	for (const [fields, problem] of cases) {
		const what = JSON.stringify(fields);
		expectProblems("add", [[what, news(fields), problem]]);
		expectProblems("check", [
			[what, paper(1, fields), problem],
			[what, news(fields)],
		]);
	}
});

const text = (length: number) => "x".repeat(length);
const address = (length: number, start = "https://example.com/") =>
	start + "a".repeat(length - start.length);
const link = (label: string, url: string) => ({ label: label, url: url });

type Cap = [
	problem: string,
	cap: number,
	fields: (length: number) => JsonObject,
];

function expectCaps(entry: (fields: JsonObject) => string[], caps: Cap[]) {
	for (const [problem, cap, fields] of caps) {
		expect(entry(fields(cap)), problem).toEqual([]);
		expect(entry(fields(cap + 1)), problem).toEqual([problem]);
	}
}

const over = (name: string, cap: number) => `${name} is over ${cap} characters`;

test("A news entry is accepted with a field at its cap and refused one past it", () => {
	const caps: Cap[] = [
		[
			over("title", FIELD_CAPS.title),
			FIELD_CAPS.title,
			(n) => ({ title: text(n) }),
		],
		[
			over("source", FIELD_CAPS.source),
			FIELD_CAPS.source,
			(n) => ({ source: text(n) }),
		],
		[
			over("description", FIELD_CAPS.description),
			FIELD_CAPS.description,
			(n) => ({ description: text(n) }),
		],
		[
			over("an author's name", FIELD_CAPS.authorName),
			FIELD_CAPS.authorName,
			(n) => ({ authors: [text(n)] }),
		],
		[
			`authors holds more than ${MAX_AUTHORS} names`,
			MAX_AUTHORS,
			(n) => ({ authors: Array(n).fill("Ada") }),
		],
		[
			over("a link's label", FIELD_CAPS.linkLabel),
			FIELD_CAPS.linkLabel,
			(n) => ({ links: [link(text(n), REPORT_URL)] }),
		],
		[
			over("a link's url", FIELD_CAPS.url),
			FIELD_CAPS.url,
			(n) => ({ links: [link("Report", address(n))] }),
		],
		[
			`links holds more than ${MAX_LINKS} links`,
			MAX_LINKS,
			(n) => ({ links: Array(n).fill(link("Report", REPORT_URL)) }),
		],
		[
			over("url", FIELD_CAPS.url),
			FIELD_CAPS.url,
			(n) => ({ url: address(n), id: `url:${address(n)}` }),
		],
	];
	for (const mode of ["add", "check"] as const) {
		expectCaps((fields) => entryProblems(news(fields), mode), caps);
	}
});

const PUBLISHED = {
	url: "https://aclanthology.org/2026.acl-long.1/",
	venue: "ACL 2026",
	from: "https://aclanthology.org/volumes/2026.acl-long.bib",
};
const PREPRINT = {
	server: "SSRN",
	url: "https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4685553",
};

test("A stored paper is accepted with a field at its cap and refused one past it", () => {
	const figureSite = "https://arxiv.org/html/";
	const caps: [name: string, cap: number, fields: (n: number) => JsonObject][] =
		[
			["title", FIELD_CAPS.title, (n) => ({ title: text(n) })],
			["abstract", FIELD_CAPS.abstract, (n) => ({ abstract: text(n) })],
			["id", FIELD_CAPS.id, (n) => ({ id: address(n, "arxiv:") })],
			["comment", FIELD_CAPS.comment, (n) => ({ comment: text(n) })],
			["venue", FIELD_CAPS.venue, (n) => ({ venue: text(n) })],
			["journal_ref", FIELD_CAPS.journalRef, (n) => ({ journal_ref: text(n) })],
			["venue_source", FIELD_CAPS.url, (n) => ({ venue_source: address(n) })],
			["pick_source", FIELD_CAPS.url, (n) => ({ pick_source: address(n) })],
			[
				"figure.src",
				FIELD_CAPS.url,
				(n) => ({ figure: { src: address(n, figureSite) } }),
			],
			[
				"figure.from",
				FIELD_CAPS.url,
				(n) => ({ figure: { src: figureSite, from: address(n) } }),
			],
			[
				"figure.caption",
				FIELD_CAPS.caption,
				(n) => ({ figure: { src: figureSite, caption: text(n) } }),
			],
			[
				"camera_ready.venue",
				FIELD_CAPS.venue,
				(n) => ({ camera_ready: { ...PUBLISHED, venue: text(n) } }),
			],
			[
				"camera_ready_pdf",
				FIELD_CAPS.url,
				(n) => ({ camera_ready_pdf: address(n) }),
			],
			[
				"preprint.server",
				FIELD_CAPS.source,
				(n) => ({ preprint: { ...PREPRINT, server: text(n) } }),
			],
			[
				"preprint.pdf",
				FIELD_CAPS.url,
				(n) => ({ preprint: { ...PREPRINT, pdf: address(n) } }),
			],
			[
				"preprint.doi",
				FIELD_CAPS.url,
				(n) => ({ preprint: { ...PREPRINT, doi: address(n, "10.2139/") } }),
			],
		];
	expectCaps(
		(fields) => entryProblems(paper(1, fields), "check"),
		caps.map(([name, cap, fields]) => [over(name, cap), cap, fields]),
	);
});

const NOT_DOIS = [
	"https://doi.org/10.18653/v1/2026.acl-long.1",
	"10.18653",
	"10.18653/v1 2026",
	"10.18653/v1/\u0000",
	42,
];
const notADoi = (name: string) =>
	`${name} must be a DOI, 10.<registrant>/<suffix>`;

test("security: a paper's published version holds an https url, its venue, where it was read and maybe a DOI, and its PDF is https", () => {
	const notHttps = "camera_ready.url must be https";
	const doiProblem = notADoi("camera_ready.doi");
	expectPaperProblems("camera_ready", [
		[PUBLISHED],
		[{ ...PUBLISHED, doi: "10.18653/v1/2026.acl-long.1" }],
		[{ ...PUBLISHED, url: "http://proceedings.mlr.press/x.html" }, notHttps],
		[{ ...PUBLISHED, url: "javascript:alert(1)" }, notHttps],
		[{ ...PUBLISHED, venue: "" }, "camera_ready.venue is missing"],
		[
			{ ...PUBLISHED, from: "file:///etc/passwd" },
			"camera_ready.from must be http or https",
		],
		[
			PUBLISHED.url,
			"camera_ready must hold a url, a venue and where it was read",
		],
		...NOT_DOIS.map((doi): [JsonObject, string] => [
			{ ...PUBLISHED, doi: doi },
			doiProblem,
		]),
	]);
	const notHttpsPdf = "camera_ready_pdf must be https";
	expectPaperProblems("camera_ready_pdf", [
		["https://dl.acm.org/doi/pdf/10.1145/1"],
		["http://dl.acm.org/doi/pdf/10.1145/1", notHttpsPdf],
		["javascript:alert(1)", notHttpsPdf],
		["file:///etc/passwd", notHttpsPdf],
		[42, notHttpsPdf],
	]);
});

test("security: a paper's preprint holds a server and an https url, and maybe an https PDF and a DOI", () => {
	const notHttps = "preprint.url must be https";
	const doiProblem = notADoi("preprint.doi");
	expectPaperProblems("preprint", [
		[PREPRINT],
		[
			{
				...PREPRINT,
				pdf: "https://papers.ssrn.com/sol3/Delivery.cfm?abstractid=4685553&type=2",
				doi: "10.2139/ssrn.4685553",
			},
		],
		[{ ...PREPRINT, url: "http://papers.ssrn.com/x" }, notHttps],
		[{ ...PREPRINT, url: "javascript:alert(1)" }, notHttps],
		[{ ...PREPRINT, pdf: "file:///etc/passwd" }, "preprint.pdf must be https"],
		[{ ...PREPRINT, server: "" }, "preprint.server is missing"],
		[PREPRINT.url, "preprint must hold a server and a url"],
		...NOT_DOIS.map((doi): [JsonObject, string] => [
			{ ...PREPRINT, doi: doi },
			doiProblem,
		]),
	]);
});

test("A paper's openalex holds its topics with field and score, and its keywords, within their caps", () => {
	const topic = {
		name: "Topic Modeling",
		field: "Computer Science",
		score: 0.2,
	};
	const openalex = { topics: [topic], keywords: ["transformer models"] };
	const topics = (fields: JsonObject) => ({
		...openalex,
		topics: [{ ...topic, ...fields }],
	});
	const wrongCount = "openalex.topics must hold 1 to 10 topics";
	const wrongScore = "openalex.topics score must be a number from 0 to 1";
	expectPaperProblems("openalex", [
		[openalex],
		[
			{
				topics: Array(10).fill({ ...topic, name: text(200) }),
				keywords: Array(20).fill(text(200)),
			},
		],
		["Topic Modeling", "openalex must hold topics and keywords"],
		[{ ...openalex, topics: [] }, wrongCount],
		[{ ...openalex, topics: Array(11).fill(topic) }, wrongCount],
		[
			topics({ name: "" }),
			"openalex.topics name must be text of up to 200 characters",
		],
		[
			topics({ field: text(201) }),
			"openalex.topics field must be text of up to 200 characters",
		],
		[topics({ score: 1.5 }), wrongScore],
		[topics({ score: "high" }), wrongScore],
		[
			{ ...openalex, keywords: Array(21).fill("a keyword") },
			"openalex.keywords must be a list of up to 20 keywords",
		],
		[
			{ ...openalex, keywords: [text(201)] },
			"openalex.keywords must be text of up to 200 characters",
		],
	]);
	for (const type of ["news", "article", "report"]) {
		const entry = news({ type: type, openalex: openalex });
		const refused = '"openalex" is not in the schema';
		expectProblems("add", [[type, entry, refused]]);
		expectProblems("check", [[type, entry, refused]]);
	}
});

const LAB_POST =
	"https://openai.com/index/combatting-adversarial-distillation/";
const LAB_FIGURE =
	"https://images.ctfassets.net/kftzwdyauwt9/v3SwlCju2INrQ6LXdq8eB/diagram.png";

test("security: a stored lab post's figure must come from the post and that lab's own https image addresses", () => {
	const notTheLabs = "figure.src must be an image address of the post's lab";
	const labPost = (figure: JsonObject, url = LAB_POST) =>
		newsAt(url, { figure: { src: LAB_FIGURE, from: url, ...figure } });
	expectProblems("check", [
		[
			"the lab's own",
			labPost({ alt: "Two layers.", caption: "Figure 1: Two layers." }),
		],
		[
			"another customer of the same image host",
			labPost({ src: "https://images.ctfassets.net/otherspace/x/y/z.png" }),
			notTheLabs,
		],
		[
			"another lab's image",
			labPost({ src: "https://assets.claude.com/9072701b.jpg" }),
			notTheLabs,
		],
		[
			"http",
			labPost({ src: LAB_FIGURE.replace("https:", "http:") }),
			notTheLabs,
		],
		[
			"a user name and password",
			labPost({ src: LAB_FIGURE.replace("https://", "https://user:secret@") }),
			notTheLabs,
		],
		[
			"a host that only starts like the lab's",
			labPost({
				src: "https://images.ctfassets.net.example.com/kftzwdyauwt9/x.png",
			}),
			notTheLabs,
		],
		["a script", labPost({ src: "javascript:alert(1)" }), notTheLabs],
		[
			"a news site",
			labPost({}, "https://www.nytimes.com/2026/11/20/technology/ai.html"),
			notTheLabs,
		],
		[
			"a blog that is not listed",
			labPost({}, "https://blog.redwoodresearch.org/p/a-post"),
			notTheLabs,
		],
		[
			"another page",
			labPost({ from: "https://openai.com/index/other/" }),
			"figure.from must be the post's url",
		],
		["an alt that is a number", labPost({ alt: 3 }), "figure.alt must be text"],
	]);
	expectProblems("add", [
		[
			"a figure sent through add",
			labPost({}),
			"a figure comes from scripts/scout/web/post-figure.ts",
		],
	]);
});

// Text

test("Two addresses are one page when only www, http, case, a last slash, a fragment or tracking parameters differ", () => {
	const page = "https://example.com/story/42";
	for (const [url, expected] of [
		[page, page],
		["https://www.example.com/story/42?utm_source=rss", page],
		["https://EXAMPLE.com/story/42/", page],
		["http://www.example.com/story/42#comments", page],
		["https://example.com/story/42?utm_medium=email&fbclid=abc", page],
		[`${page}?gclid=1&msclkid=2&mc_cid=3&mc_eid=4`, page],
		[`${page}?utm_campaign=autumn&utm_content=link&utm_term=buoys`, page],
		["https://example.com/story/43", "https://example.com/story/43"],
		[`${page}?id=1&utm_source=rss`, `${page}?id=1`],
		[`${page}?id=2`, `${page}?id=2`],
	] as const) {
		expect(normalizeUrl(url), url).toBe(expected);
	}
});

test("A description is usable when it holds 8 or more words once links are taken out", () => {
	for (const [description, usable] of [
		["", false],
		["Introduction", false],
		[
			"Paper: https://arxiv.org/abs/2609.35291 • Code: https://github.com/x",
			false,
		],
		[
			"Read https://a.example/1 https://b.example/2 https://c.example/3 and four more words here",
			false,
		],
		["One two three four five six seven eight", true],
		["One two three four five six seven", false],
		["One — two • three – four · five / six & seven", false],
		["研究人员今天公布了最新语言模型安全评估结果与详细实验数据。", true],
		["简介", false],
		["文章简介", false],
	] as const) {
		expect(isUsableDescription(description), description).toBe(usable);
	}
});

test('A text is cut at a word and ends in "…"; one that fits is left alone', () => {
	expect(cutAtWord("Sparse probes", 13)).toBe("Sparse probes");
	expect(cutAtWord("Sparse probes find features", 14)).toBe("Sparse…");
	expect(cutAtWord("Sparse probes find features", 15)).toBe("Sparse probes…");
	expect(cutAtWord("Sparseprobesfindfeatures", 10)).toBe("Sparsepro…");
});

test("security: escape sequences and control characters are taken out of a text", () => {
	for (const [written, kept] of [
		["Buoys\u001b[2J cut", "Buoys cut"],
		["\u001b[31mred\u001b[0m and \u001b]0;title\u0007plain", "red and plain"],
		["a\u0000b\tc\nd\re\u007ff\u0085g\u009fh", "abcdefgh"],
		["Café — it’s 5 °C", "Café — it’s 5 °C"],
	] as const) {
		expect(withoutControlCharacters(written)).toBe(kept);
	}
});

test("security: a control character is any of C0, DEL, C1, U+2028 and U+2029", () => {
	for (const character of "\n\t\u001b\u007f\u0085\u009b\u2028\u2029") {
		expect(
			hasControlCharacter(`a${character}b`),
			`U+${character.charCodeAt(0).toString(16)}`,
		).toBe(true);
	}
	for (const plain of ["Café — it’s 5 °C", "a b", "日本語"]) {
		expect(hasControlCharacter(plain), plain).toBe(false);
	}
});

// checkText

const FIRST_LINE = digestLine("2026-09-26", [paper(1), newsStory(30)]);

test("A well-formed file passes the check with its lines and entries counted, blank lines left out", () => {
	const last = digestText("2026-09-27", [paper(2)]);
	const passes = { lines: 2, entries: 3, problems: [] };
	expect(checkText(`${FIRST_LINE}\n${last}\n\n`)).toEqual(passes);
	expect(checkText(FIRST_LINE + last)).toEqual(passes);
	expect(checkText(FIRST_LINE + last.slice(0, -1))).toEqual(passes);
});

const unloaded = (line: number) =>
	expect.stringMatching(
		new RegExp(`^line ${line}: doesn't load( \\(at column \\d+\\))?$`),
	);

test("privacy: a line that doesn't load is named by its number and never quoted", () => {
	const story = JSON.stringify(
		newsStory(31, { description: "Hinton's SECRET-7f3a" }),
	);
	const start = 'digest({"date":"2026-09-27","entries":[';
	const extraComma = `${start + story},]});`;
	expect(() => JSON.parse(extraComma.slice("digest(".length, -2))).toThrow(
		"7f3a",
	);
	const cases: [what: string, lines: string, ...problems: unknown[]][] = [
		["a comma after the last entry", extraComma, unloaded(2)],
		[
			"a \\' escape",
			`${start + story.replace("Hinton's", "Hinton\\'s")}]});`,
			unloaded(2),
		],
		["not a digest", "SECRET-7f3a(not a digest)", unloaded(2)],
		[
			"a line wrapped in two",
			`${start}\n${story}]});`,
			unloaded(2),
			unloaded(3),
		],
		[
			"a bad line before another",
			`not a digest\n${digestText("2026-10-4", [])}`,
			unloaded(2),
			"line 3: date must be YYYY-MM-DD",
		],
	];
	for (const [what, lines, ...problems] of cases) {
		expect(checkText(FIRST_LINE + lines).problems, what).toEqual(problems);
	}
});

test("A bad date, entries that are not a list, a bad entry and an id on two lines are named with their line", () => {
	const notADate = "line 2: date must be YYYY-MM-DD";
	const cases: [line: string, ...problems: string[]][] = [
		[digestText("2026-10-4", [paper(2)]), notADate],
		[digestText("2026-02-30", [paper(2)]), notADate],
		[
			'digest({"date":"2026-09-27","entries":{}});',
			"line 2: entries must be a list",
		],
		[
			digestText("2026-09-27", [paper(2, { title: "" }), "not an entry"]),
			"line 2: arxiv:2601.00002: title is missing",
			"line 2: entry 2 is not an object",
		],
		[
			digestText("2026-09-27", [paper(2, { id: undefined })]),
			"line 2: entry 1: id is missing",
		],
		[
			digestText("2026-09-27", [newsStory(36, { summary: "A summary." })]),
			'line 2: url:https://example.com/news/36: "summary" is not in the schema',
		],
		[
			`${digestLine("2026-09-27", [paper(2)])}${digestText("2026-09-28", [paper(1)])}`,
			"id arxiv:2601.00001 is on lines 1 and 3",
		],
	];
	for (const [line, ...problems] of cases) {
		expect(checkText(FIRST_LINE + line).problems, line).toEqual(problems);
	}
});

// Status

const papers = (...numbers: number[]) => numbers.map((n) => paper(n));

test("status lists the week's missing days, counts all of today's lines, and lists the last 7 days' news, newest first", () => {
	const text =
		digestLine("2026-09-26", [newsStory(34)]) +
		digestLine("2026-09-27", [newsStory(33, { type: "report" })]) +
		digestLine("2026-10-02", [...papers(5, 6, 7), paper(8)]) +
		digestLine("2026-10-03", [...papers(1, 2), newsStory(31)]) +
		digestLine("2026-09-30", [newsStory(32, { type: "article" })]) +
		digestLine("2026-10-03", [
			paper(3),
			paper(4, { pick: "surprise" }),
			newsStory(35, { type: "report" }),
		]) +
		digestLine("2026-09-24", [newsStory(36)]);
	expect(statusText(text, "2026-10-03", null)).toBe(
		`today: 2026-10-03 (Asia/Jakarta)
days without papers in the last 7: 2026-09-26, 2026-09-27, 2026-09-28, 2026-09-29, 2026-09-30, 2026-10-01
papers today: 3
surprise today: yes
news, articles and reports today: 2
news, articles and reports from the last 7 days:
2026-10-03 news url:https://example.com/news/31 Fixture news story 31
2026-10-03 report url:https://example.com/news/35 Fixture news story 35
2026-09-30 article url:https://example.com/news/32 Fixture news story 32
2026-09-27 report url:https://example.com/news/33 Fixture news story 33
`,
	);
});

test("status has nothing today for an empty file", () => {
	expect(statusText("", "2026-10-05", null)).toBe(
		`today: 2026-10-05 (Asia/Jakarta)
days without papers in the last 7: 2026-09-28, 2026-09-29, 2026-09-30, 2026-10-01, 2026-10-02, 2026-10-03, 2026-10-04
papers today: 0
surprise today: no
news, articles and reports today: 0
news, articles and reports from the last 7 days: none
`,
	);
});

test("status with --date counts that day, and lists news from the week before it through the newest digest", () => {
	const text =
		digestLine("2026-10-03", [newsStory(9)]) +
		digestLine("2026-10-04", [newsStory(8)]) +
		digestLine("2026-10-10", [
			...papers(1, 2),
			paper(4, { pick: "surprise" }),
		]) +
		digestLine("2026-10-12", [...papers(11, 12, 13), newsStory(0)]);
	expect(statusText(text, "2026-10-12", "2026-10-10")).toBe(
		`today: 2026-10-10 (Asia/Jakarta, set by --date)
days without papers in the last 7: 2026-10-05, 2026-10-06, 2026-10-07, 2026-10-08, 2026-10-09, 2026-10-11
papers today: 2
surprise today: yes
news, articles and reports today: 0
news, articles and reports from the last 7 days:
2026-10-12 news url:https://example.com/news/0 Fixture news story 0
2026-10-04 news url:https://example.com/news/8 Fixture news story 8
`,
	);
});

test("A day is missing without a paper on a line that loads, whatever the order of the lines, and today never is", () => {
	const week = ["05", "06", "07", "08", "09", "10", "11"].map(
		(day) => `2026-10-${day}`,
	);
	const filled = week.map((day, n) => digestLine(day, [paper(n)]));
	const news = digestLine("2026-10-09", [newsStory(1)]);
	const broken = filled[5]?.replace("}]});", "},]});") ?? "";
	expect(missingDays(filled.join(""), "2026-10-12")).toEqual([]);
	expect(missingDays("", "2026-10-12")).toEqual(week);
	expect(missingDays(filled.with(4, news).join(""), "2026-10-12")).toEqual([
		"2026-10-09",
	]);
	expect(
		missingDays(
			`${filled.with(5, broken).join("")}not a digest\n`,
			"2026-10-12",
		),
	).toEqual(["2026-10-10"]);
	const acrossMonths = [
		"2026-10-02",
		"2026-09-25",
		"2026-09-27",
		"2026-10-04",
		"2026-09-30",
	].map((day, n) => digestLine(day, [paper(n)]));
	expect(missingDays(acrossMonths.join(""), "2026-10-03")).toEqual([
		"2026-09-26",
		"2026-09-28",
		"2026-09-29",
		"2026-10-01",
	]);
});
