import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { checkText } from "../../scripts/digests/digests.ts";
import { appendDigestLine } from "../../scripts/digests/digests-file.ts";
import { parseFeed } from "../../scripts/scout/arxiv/api.ts";
import { feedItems } from "../../scripts/scout/newsfeed/feed.ts";
import { crossrefEntry } from "../../scripts/scout/proceedings/sites.ts";
import { pageDescriptions } from "../../scripts/scout/web/describe.ts";
import { cleanEntry, cleanText } from "../../shared/clean-text.ts";
import { isJsonObject } from "../../shared/narrow.ts";
import { closeServers, serve } from "./local-server.ts";

afterAll(closeServers);

const ENTITY = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i;
const TAG = /<\/?[a-z][a-z0-9:-]*(?:\s[^<>]*)?\/?>/i;

function fixture(name: string) {
	return readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
}

function crossrecord(name: string): unknown {
	const answer: unknown = JSON.parse(fixture(`crossref/${name}`));
	assert.ok(isJsonObject(answer));
	return answer.message;
}

function textOf(entry: unknown) {
	assert.ok(isJsonObject(entry));
	const fields = [entry.title, entry.source, entry.abstract, entry.description];
	if (Array.isArray(entry.authors)) {
		fields.push(...entry.authors);
	}
	return fields.filter((field) => typeof field === "string").join("\n");
}

function assertNoMarkup(text: string) {
	assert.doesNotMatch(text, ENTITY);
	assert.doesNotMatch(text, TAG);
}

test("A Crossref abstract escaped twice shows the > sign, and no tags or heading", () => {
	const doi = "10.1098/rspb.2026.2014";
	const entry = cleanEntry(
		crossrefEntry(crossrecord("10.1098_rspb.2026.2014.json"), doi),
	);
	assertNoMarkup(textOf(entry));
	assert.ok(isJsonObject(entry) && typeof entry.abstract === "string");
	assert.match(entry.abstract, /significant \(>1%\) cutaneous/);
	assert.match(entry.abstract, /^Skin is rarely used/);
});

test("An SSRN record's escaped line breaks in Crossref become spaces", () => {
	const doi = "10.2139/ssrn.4685553";
	const entry = cleanEntry(
		crossrefEntry(crossrecord("10.2139_ssrn.4685553.json"), doi),
	);
	assertNoMarkup(textOf(entry));
	assert.ok(isJsonObject(entry) && typeof entry.abstract === "string");
	assert.match(entry.abstract, /of their data\. In this Essay/);
});

test("A Semantic Scholar abstract shows no codes or tags", async () => {
	const body = fixture("semantic-scholar/10.1098_rspb.2026.2014.json");
	const base = await serve((_incoming, out) => {
		out.writeHead(200, { "content-type": "application/json" });
		out.end(body);
	});
	process.env.SEMANTIC_SCHOLAR_API = base;
	const { semanticScholarAbstract } = await import(
		"../../scripts/scout/proceedings/semantic-scholar.ts"
	);
	const answer = await semanticScholarAbstract("10.1098/rspb.2026.2014", "k");
	assert.ok("abstract" in answer);
	assertNoMarkup(answer.abstract);
	assert.match(answer.abstract, /Skin is rarely used/);
});

test("A publisher page's description shows its characters", () => {
	const page = fixture("publisher/plos-pone.0285815.html");
	const descriptions = pageDescriptions(page);
	assert.ok(descriptions.length > 0);
	for (const description of descriptions) {
		assertNoMarkup(description);
	}
	assert.match(descriptions[0] ?? "", /potential users’ behavioral/);
});

test("An arXiv answer keeps its text as arXiv sent it", () => {
	const papers = parseFeed(fixture("arxiv-api-2507.11473-fresh.xml"));
	assert.ok(papers.length > 0);
	for (const paper of papers) {
		const entry = cleanEntry(paper);
		assert.deepEqual(entry, paper);
		assertNoMarkup(textOf(entry));
	}
});

test("A news feed item shows its characters and no tags", () => {
	const items = feedItems(
		fixture("newsfeed/sea-lion-feed.xml"),
		"https://sea-lion.ai/feed/",
	);
	assert.ok(items.length > 0);
	for (const item of items) {
		const entry = cleanEntry({
			id: `url:${item.url}`,
			type: "news",
			title: item.title,
			authors: item.authors,
			source: "SEA-LION",
			url: item.url,
			description: item.description,
		});
		assertNoMarkup(textOf(entry));
	}
});

test("Markup escaped twice is dropped", () => {
	assert.equal(cleanText("&amp;lt;i&amp;gt;x", "markup"), "x");
});

test("Paragraph tags become a space, and inline tags become nothing", () => {
	assert.equal(cleanText("<jats:p>A.</jats:p><jats:p>B", "markup"), "A. B");
	assert.equal(cleanText("CO<sub>2</sub> rose", "markup"), "CO2 rose");
});

test("A JATS title is dropped with its text", () => {
	const abstract = '<jats:title id="t1">Abstract</jats:title><jats:p>Text.';
	assert.equal(cleanText(abstract, "markup"), "Text.");
});

test("Tags inside $…$ stay as written", () => {
	const text = "Let $a<sub>b</sub>$ hold, with <i>c</i>.";
	assert.equal(cleanText(text, "markup"), "Let $a<sub>b</sub>$ hold, with c.");
});

test("An arXiv abstract's comparisons and tag names stay unchanged", () => {
	const abstract = String.raw`For $0<b \leq 1$ and $c>0$, the <b> tag stays.`;
	const entry = cleanEntry({ id: "arxiv:2501.00001", abstract: abstract });
	assert.ok(isJsonObject(entry));
	assert.equal(entry.abstract, abstract);
});

test("Comparisons that look like tags stay unchanged", () => {
	assert.equal(cleanText("n<k and k>m", "markup"), "n<k and k>m");
	assert.equal(cleanText("x <i and j> y", "markup"), "x <i and j> y");
	assert.equal(
		cleanText("significant (p<0.05)", "markup"),
		"significant (p<0.05)",
	);
});

test("A lone MathML formula keeps its text", () => {
	const text =
		"<jats:inline-formula><mml:math><mml:mi>x</mml:mi><mml:mo>=</mml:mo>" +
		"<mml:mn>1</mml:mn></mml:math></jats:inline-formula> holds";
	assert.equal(cleanText(text, "markup"), "x=1 holds");
});

test("A JATS reference keeps its number", () => {
	const text = 'See <jats:xref ref-type="bibr" rid="b1">1</jats:xref>.';
	assert.equal(cleanText(text, "markup"), "See 1.");
});

test("JATS named content keeps its text", () => {
	const text =
		'In <jats:named-content content-type="genus">Homo</jats:named-content> sapiens';
	assert.equal(cleanText(text, "markup"), "In Homo sapiens");
});

test("A JATS address keeps its text", () => {
	const text = "Data at <jats:uri>https://example.org/d</jats:uri>.";
	assert.equal(cleanText(text, "markup"), "Data at https://example.org/d.");
});

test("Publisher HTML sections, headings, spans and links become text", () => {
	const text =
		'<div><h2>Background</h2><p>Text <span class="x">here</span> and ' +
		'<a href="https://example.org">link</a>.</p></div>';
	assert.equal(cleanText(text, "markup"), "Background Text here and link.");
});

test("Older HTML tags become text", () => {
	const text =
		"<font color=\"red\">Red</font>, <small>small</small> and <abbr title='t'>AI</abbr>";
	assert.equal(cleanText(text, "markup"), "Red, small and AI");
});

test("A formula given as both TeX and MathML keeps only the TeX", () => {
	const tex =
		"\\documentclass[12pt]{minimal}\\usepackage{amsmath}" +
		"\\begin{document}$$x^{2}$$\\end{document}";
	const text =
		"Let <jats:inline-formula><jats:alternatives>" +
		`<jats:tex-math id="m1">${tex}</jats:tex-math>` +
		"<mml:math><mml:msup><mml:mi>x</mml:mi><mml:mn>2</mml:mn></mml:msup>" +
		"</mml:math></jats:alternatives></jats:inline-formula> grow.";
	assert.equal(cleanText(text, "markup"), "Let $$x^{2}$$ grow.");
	const bare =
		"<jats:alternatives><jats:tex-math>x_1 &lt; y</jats:tex-math>" +
		"<mml:math><mml:mi>x</mml:mi></mml:math></jats:alternatives>";
	assert.equal(cleanText(bare, "markup"), "$x_1 < y$");
});

test("A control character escaped in a title is removed, and the line passes the check", () => {
	const folder = mkdtempSync(join(tmpdir(), "clean-text-"));
	try {
		const file = join(folder, "digests.js");
		appendDigestLine(file, "2026-12-21", [
			{
				id: "url:https://example.com/a",
				type: "news",
				title: "Safety&#1; case",
				published: "2026-12-20",
				source: "Example",
				url: "https://example.com/a",
			},
		]);
		const text = readFileSync(file, "utf8");
		assert.match(text, /"title":"Safety case"/);
		assert.deepEqual(checkText(text).problems, []);
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});

test("Tags around prices are stripped, since prices are not TeX", () => {
	assert.equal(
		cleanText("Price <b>$5</b> or <b>$7</b>", "markup"),
		"Price $5 or $7",
	);
	assert.equal(
		cleanText("<p>Pay $5.</p><p>Or pay $7.</p>", "markup"),
		"Pay $5. Or pay $7.",
	);
});

test("Script and style elements are dropped with their content", () => {
	const text = "A<script>alert(1)</script> B<style>p { color: red }</style> C";
	assert.equal(cleanText(text, "markup"), "A B C");
});

test("Zero-width spaces and word joiners are removed", () => {
	assert.equal(
		cleanText("zero\u200bwidth\u2060join", "plain"),
		"zerowidthjoin",
	);
});

test("200 KB of unclosed elements is cleaned in well under a second", () => {
	for (const unit of ["<script>", "<jats:title>", "<jats:alternatives>"]) {
		const text = `${unit}x `.repeat(200_000 / (unit.length + 2));
		const started = performance.now();
		const cleaned = cleanText(text, "markup");
		const elapsed = performance.now() - started;
		assert.ok(elapsed < 250, `${unit} took ${elapsed} ms`);
		assert.equal(cleaned, "x ".repeat(200_000 / (unit.length + 2)).trim());
	}
});
