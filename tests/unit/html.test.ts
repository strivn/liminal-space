import assert from "node:assert/strict";
import { test } from "vitest";
import { htmlToText, tagsNamed } from "../../scripts/lib/html.ts";
import { figureFromHtml } from "../../scripts/scout/arxiv/figure.ts";
import { expectLinearReading } from "../support/growth.ts";

test("the tag reader finds every tag of a given name in any letter case, with its text and position", () => {
	const html = '<p>One</p><META name="a" content="1"><meta\ncontent="2">';

	assert.deepEqual(tagsNamed(html, ["meta"]), [
		{
			name: "meta",
			closing: false,
			text: '<META name="a" content="1">',
			start: 10,
			end: 37,
		},
		{
			name: "meta",
			closing: false,
			text: '<meta\ncontent="2">',
			start: 37,
			end: 55,
		},
	]);
});

test('the tag reader keeps a ">" inside single or double quotes as part of the tag', () => {
	const html = `<meta content="a > b"><meta content='c > d'>`;

	assert.deepEqual(
		tagsNamed(html, ["meta"]).map((tag) => tag.text),
		[`<meta content="a > b">`, `<meta content='c > d'>`],
	);
});

test("the tag reader tells opening tags from closing ones, for several tag names at once", () => {
	const html = "<figure><img src=x.png></figure><object data=y.svg>";

	assert.deepEqual(
		tagsNamed(html, ["figure", "img"]).map((tag) => [tag.name, tag.closing]),
		[
			["figure", false],
			["img", false],
			["figure", true],
		],
	);
});

test("the tag reader asked for meta does not match metadata", () => {
	assert.deepEqual(tagsNamed("<metadata><figures><meta>", ["meta"]).length, 1);
});

test("the tag reader given no names returns every tag, but no comment or doctype", () => {
	const html = "<!doctype html><!-- note --><p>One <b>two</b></p>";

	assert.deepEqual(
		tagsNamed(html, null).map((tag) => tag.text),
		["<p>", "<b>", "</b>", "</p>"],
	);
});

test("after a quote that never closes, the tag reader still finds the next tag", () => {
	const html = '<meta content="unclosed> <meta name="description" content="x">';

	assert.deepEqual(
		tagsNamed(html, ["meta"]).map((tag) => tag.text),
		['<meta name="description" content="x">'],
	);
});

const PAGE_BYTES = 400 * 1024;

test("security: the tag reader reads 400 KB of tags that never close in time in step with their size", () => {
	expectLinearReading("<meta ", PAGE_BYTES, (page) => {
		assert.equal(tagsNamed(page, ["meta"]).length, 0);
	});
});

const BASE = "https://arxiv.org/html/2507.11473v1";
const FIGURE_SHAPES: [string, string, (repeated: string) => string][] = [
	["comments that never close", "<!-- ", (repeated) => repeated],
	["scripts that never close", "<script ", (repeated) => repeated],
	[
		"figcaption tags that never close",
		"<figcaption ",
		(repeated) => `<figure>${repeated}</figure>`,
	],
	[
		"tags that never close in Figure 1's caption",
		"<a ",
		(repeated) =>
			`<figure><figcaption>Figure 1: ${repeated}</figcaption></figure>`,
	],
	[
		"math tags that never close in Figure 1's caption",
		"<math ",
		(repeated) =>
			`<figure><figcaption>Figure 1: ${repeated}</figcaption></figure>`,
	],
	[
		"image tags that never close in Figure 1",
		"<img ",
		(repeated) =>
			`<figure><figcaption>Figure 1: A plot.</figcaption>${repeated}</figure>`,
	],
];

for (const [what, unit, wrap] of FIGURE_SHAPES) {
	test(`security: finding Figure 1 in 400 KB of ${what} takes time in step with their size`, () => {
		expectLinearReading(unit, PAGE_BYTES, (repeated) => {
			figureFromHtml(wrap(repeated), BASE);
		});
	});
}

test("text from HTML: a tag split around another tag, such as <scr<b>ipt>, leaves no tag behind", () => {
	const text = htmlToText("a<scr<b>ipt>alert(1)</scr<b>ipt>b");

	assert.equal(text, "aipt>alert(1)ipt>b");
	assert.doesNotMatch(text, /<[^>]*>/);
});

test("text from HTML: an encoded &lt;b&gt; stays visible as <b> instead of being removed as a tag", () => {
	assert.equal(
		htmlToText("<p>&lt;b&gt; tags &amp; more</p>"),
		"<b> tags & more",
	);
});

test("a page of 200,000 unclosed tags is stripped in time in step with its size", () => {
	expectLinearReading("<", 200_000, (unclosed) => {
		assert.equal(htmlToText(`<p>kept</p>${unclosed}`), `kept${unclosed}`);
	});
});
