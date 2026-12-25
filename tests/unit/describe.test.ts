import assert from "node:assert/strict";
import { test } from "vitest";
import type * as Describe from "../../scripts/scout/web/describe.ts";

const SCRIPT = new URL("../../scripts/scout/web/describe.ts", import.meta.url);

function page(headTags: string) {
	return [
		"<!doctype html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		"<title>Fixture page</title>",
		'<meta property="og:title" content="Fixture page">',
		headTags,
		"</head>",
		"<body><p>Body text, which is not the description.</p></body>",
		"</html>",
	].join("\n");
}

async function firstDescription(html: string) {
	const { pageDescriptions }: typeof Describe = await import(SCRIPT.href);
	return pageDescriptions(html)[0] || null;
}

test("The publisher's og:description is copied", async () => {
	const { pageDescription }: typeof Describe = await import(SCRIPT.href);
	const html = page(
		'<meta property="og:description" content="Forty ocean buoys now report Java Sea temperatures every ten minutes.">',
	);
	assert.equal(
		pageDescription(html),
		"Forty ocean buoys now report Java Sea temperatures every ten minutes.",
	);
});

test("Without og:description, the meta description is copied", async () => {
	const { pageDescription }: typeof Describe = await import(SCRIPT.href);
	const html = page(
		'<meta name="description" content="Buoys cut the rainfall outlook error by a third.">',
	);
	assert.equal(
		pageDescription(html),
		"Buoys cut the rainfall outlook error by a third.",
	);
});

test("A description too short to say anything gives way to the meta description", async () => {
	const { pageDescription }: typeof Describe = await import(SCRIPT.href);
	const html = page(
		'<meta property="og:description" content="Linkpost to arXiv: https://arxiv.org/abs/2610.02557">\n<meta name="description" content="Buoys cut the rainfall outlook error by a third this year.">',
	);
	assert.equal(
		pageDescription(html),
		"Buoys cut the rainfall outlook error by a third this year.",
	);
});

test("A page whose descriptions are all too short gives null", async () => {
	const { pageDescription }: typeof Describe = await import(SCRIPT.href);
	const html = page(
		'<meta property="og:description" content="Introduction">\n<meta name="description" content="Introduction">',
	);
	assert.equal(pageDescription(html), null);
});

test("A usable og:description still wins over a usable meta description", async () => {
	const { pageDescription }: typeof Describe = await import(SCRIPT.href);
	const html = page(
		'<meta name="description" content="Buoys cut the rainfall outlook error by a third this year.">\n<meta property="og:description" content="Forty ocean buoys now report Java Sea temperatures every ten minutes.">',
	);
	assert.equal(
		pageDescription(html),
		"Forty ocean buoys now report Java Sea temperatures every ten minutes.",
	);
});

test("pageDescriptions lists og:description first, then the meta description", async () => {
	const { pageDescriptions }: typeof Describe = await import(SCRIPT.href);
	const html = page(
		'<meta name="description" content="From the meta tag.">\n<meta property="og:description" content="From the og tag.">',
	);
	assert.deepEqual(pageDescriptions(html), [
		"From the og tag.",
		"From the meta tag.",
	]);
});

test("og:description wins over the meta description whichever comes first in the head", async () => {
	const ogFirst = page(
		'<meta property="og:description" content="From the og tag.">\n<meta name="description" content="From the meta tag.">',
	);
	const metaFirst = page(
		'<meta name="description" content="From the meta tag.">\n<meta property="og:description" content="From the og tag.">',
	);
	assert.equal(await firstDescription(ogFirst), "From the og tag.");
	assert.equal(await firstDescription(metaFirst), "From the og tag.");
});

test("An empty og:description falls back to the meta description", async () => {
	const empty = page(
		'<meta property="og:description" content="">\n<meta name="description" content="From the meta tag.">',
	);
	const blank = page(
		'<meta property="og:description" content="   \n ">\n<meta name="description" content="From the meta tag.">',
	);
	assert.equal(await firstDescription(empty), "From the meta tag.");
	assert.equal(await firstDescription(blank), "From the meta tag.");
});

test("Entities are decoded and whitespace collapsed", async () => {
	const html = page(
		'<meta property="og:description" content="Asked &quot;Which theory?&quot; they&#x27;re   consistent &amp;\n firm">',
	);
	assert.equal(
		await firstDescription(html),
		'Asked "Which theory?" they\'re consistent & firm',
	);
});

test("The basic named entities and decimal and hex character references are decoded", async () => {
	const cases = [
		["&quot;", '"'],
		["&#x27;", "'"],
		["&#39;", "'"],
		["&apos;", "'"],
		["&amp;", "&"],
		["&lt;", "<"],
		["&gt;", ">"],
		["&#8212;", "—"],
		["&#x2014;", "—"],
		["&#X2014;", "—"],
	];
	for (const [entity, character] of cases) {
		const html = page(
			`<meta property="og:description" content="a ${entity} b">`,
		);
		assert.equal(
			await firstDescription(html),
			`a ${character} b`,
			`decoding ${entity}`,
		);
	}
});

test("Text escaped twice shows its characters, and the markup it spells is dropped", async () => {
	const html = page(
		'<meta property="og:description" content="Write &amp;lt;p&amp;gt;it and &amp;amp;">',
	);
	assert.equal(await firstDescription(html), "Write it and &");
});

test("References escaped twice, for <, > and & too, become their characters", async () => {
	const html = page(
		'<meta property="og:description" content="Indonesia&amp;#39;s and Indonesia&amp;rsquo;s &amp;quot;AI&amp;quot; plan &amp;#38; 2 &amp;#60; 3">',
	);
	assert.equal(
		await firstDescription(html),
		'Indonesia\'s and Indonesia’s "AI" plan & 2 < 3',
	);
});

test("Whitespace is collapsed and trimmed", async () => {
	const html = page(
		'<meta name="description" content="\n\t  One\t\ttwo \n\n three  ">',
	);
	assert.equal(await firstDescription(html), "One two three");
});

test("Attribute order, quote style, letter case, extra attributes and a closing slash don't change the description", async () => {
	const tags = [
		'<meta property="og:description" content="Same text.">',
		'<meta content="Same text." property="og:description">',
		"<meta property='og:description' content='Same text.'>",
		'<META PROPERTY="og:description" CONTENT="Same text.">',
		'<meta data-rh="true" property="og:description" content="Same text." />',
		'<meta content="Same text." name="description">',
		"<meta name='description' content='Same text.'>",
		'<META NAME="description" CONTENT="Same text.">',
	];
	for (const tag of tags) {
		assert.equal(await firstDescription(page(tag)), "Same text.", tag);
	}
});

test("A quote of the other kind inside the content is kept", async () => {
	assert.equal(
		await firstDescription(
			page(`<meta property="og:description" content="They're here.">`),
		),
		"They're here.",
	);
	assert.equal(
		await firstDescription(
			page(`<meta property='og:description' content='Say "yes".'>`),
		),
		'Say "yes".',
	);
});

test("A page without a description gives null", async () => {
	assert.equal(await firstDescription(page("")), null);
	assert.equal(
		await firstDescription(page('<meta property="og:description" content="">')),
		null,
	);
	assert.equal(
		await firstDescription(page('<meta name="description" content="  ">')),
		null,
	);
	assert.equal(
		await firstDescription(
			page(
				'<meta property="og:description" content="">\n<meta name="description" content="">',
			),
		),
		null,
	);
});

test("Named entities are decoded", async () => {
	const named = page(
		'<meta property="og:description" content="A user&rsquo;s view &mdash; it&rsquo;s here&hellip;">',
	);
	const nbsp = page(
		'<meta property="og:description" content="One&nbsp;two &nbsp; three">',
	);
	assert.equal(await firstDescription(named), "A user’s view — it’s here…");
	assert.equal(await firstDescription(nbsp), "One two three");
});

test("A character reference past the last Unicode code point becomes the replacement character", async () => {
	const html = page(
		'<meta property="og:description" content="Bad &#x110000; reference">',
	);
	assert.equal(await firstDescription(html), "Bad � reference");
});

test("An unquoted content value is read", async () => {
	assert.equal(
		await firstDescription(page("<meta name=description content=Unquoted>")),
		"Unquoted",
	);
	assert.equal(
		await firstDescription(
			page("<meta property=og:description content=Unquoted>"),
		),
		"Unquoted",
	);
});

test('A semicolon-less reference before "=" stays as written in an attribute', async () => {
	const html = page('<meta property="og:description" content="AT&T &copy=x">');
	assert.equal(await firstDescription(html), "AT&T &copy=x");
});

test("A page in another character set: non-ASCII text comes back as written", async () => {
	const html = page(
		'<meta property="og:description" content="Café crème — l’été, naïve">',
	);
	assert.equal(await firstDescription(html), "Café crème — l’été, naïve");
});

test("A page in another character set: the charset tags are not descriptions", async () => {
	const httpEquiv =
		'<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">';
	const charset = '<meta charset="windows-1252">';
	assert.equal(await firstDescription(page(`${httpEquiv}\n${charset}`)), null);
	assert.equal(
		await firstDescription(
			page(
				`${httpEquiv}\n<meta property="og:description" content="Same text.">`,
			),
		),
		"Same text.",
	);
	assert.equal(
		await firstDescription(
			page(`${httpEquiv}\n<meta name="description" content="Same text.">`),
		),
		"Same text.",
	);
});

test("A summary gets the [AI Summarized] label in front", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	assert.equal(
		summaryText("The council voted to fund forty buoys."),
		"[AI Summarized] The council voted to fund forty buoys.",
	);
});

test("A summary that already carries the label isn't labelled twice", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	assert.equal(
		summaryText("[AI Summarized] Forty buoys."),
		"[AI Summarized] Forty buoys.",
	);
});

test("Line breaks and runs of spaces in a summary become single spaces", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	const spaced =
		"Forty buoys now report\nJava Sea temperatures   every ten minutes.";
	assert.equal(
		summaryText(spaced),
		"[AI Summarized] Forty buoys now report Java Sea temperatures every ten minutes.",
	);
});

test("Tabs and Windows line breaks in a summary become single spaces", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	assert.equal(
		summaryText("One\r\ntwo\t\tthree"),
		"[AI Summarized] One two three",
	);
});

test("Whitespace at the ends of a summary is trimmed", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	assert.equal(summaryText("  \n Kept. \n"), "[AI Summarized] Kept.");
});

test("The label is recognised after whitespace is collapsed", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	assert.equal(
		summaryText(" [AI Summarized]\n  Forty buoys."),
		"[AI Summarized] Forty buoys.",
	);
});

test("Only the exact label counts as the label", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	assert.equal(
		summaryText("[ai summarized] Forty buoys."),
		"[AI Summarized] [ai summarized] Forty buoys.",
	);
});

test("An empty summary gives null", async () => {
	const { summaryText }: typeof Describe = await import(SCRIPT.href);
	assert.equal(summaryText(""), null);
	assert.equal(summaryText("   \n\t  "), null);
});

test("a Chinese description of eight or more segmented words is usable without spaces", async () => {
	const { pageDescription }: typeof Describe = await import(SCRIPT.href);
	const chinese = "研究人员今天公布了最新语言模型安全评估结果与详细实验数据。";
	assert.equal(
		pageDescription(
			page(`<meta property="og:description" content="${chinese}">`),
		),
		chinese,
	);
	assert.equal(
		pageDescription(page('<meta property="og:description" content="简介">')),
		null,
	);
	assert.equal(
		pageDescription(
			page('<meta property="og:description" content="文章简介">'),
		),
		null,
	);
});
