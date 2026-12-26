import assert from "node:assert/strict";
import { test } from "vitest";
import {
	pageDescription,
	pageDescriptions,
	summaryText,
} from "../../scripts/scout/web/describe.ts";
import { expectLinearReading } from "../support/growth.ts";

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

const og = (text: string) =>
	`<meta property="og:description" content="${text}">`;
const meta = (text: string) => `<meta name="description" content="${text}">`;

const BUOYS =
	"Forty ocean buoys now report Java Sea temperatures every ten minutes.";
const FULL_LENGTH = `${"abcd ".repeat(99)}abcde`;
const OUTLOOK = "Buoys cut the rainfall outlook error by a third this year.";

test.each([
	["the publisher's og:description", og(BUOYS), BUOYS],
	["the meta description without an og:description", meta(OUTLOOK), OUTLOOK],
	[
		"the meta description when og:description is too short to say anything",
		`${og("Linkpost to arXiv: https://arxiv.org/abs/2610.02557")}\n${meta(OUTLOOK)}`,
		OUTLOOK,
	],
	[
		"nothing when both are too short",
		`${og("Introduction")}\n${meta("Introduction")}`,
		null,
	],
	[
		"a usable og:description over a usable meta",
		meta(OUTLOOK) + og(BUOYS),
		BUOYS,
	],
	[
		"the one after 300 KB of inline style",
		`<style>${"a { color: red; } ".repeat(18_000)}</style>${og(BUOYS)}`,
		BUOYS,
	],
	["whole at 500 characters", og(FULL_LENGTH), FULL_LENGTH],
	[
		"cut at a word past 500 characters",
		og("abcdefghi ".repeat(80)),
		`${"abcdefghi ".repeat(49).trim()}…`,
	],
])("The description copied from a page is %s", (_what, tags, expected) => {
	assert.equal(pageDescription(page(tags)), expected);
});

test("security: a description is read from the head only: a tag planted in the body is ignored", () => {
	const planted = page("").replace("<p>", `<p>${og(BUOYS)}`);
	assert.equal(pageDescription(planted), null);
});

test("security: a page of 2 MB that repeats an unclosed <meta tag gives no description, in time in step with its size", () => {
	expectLinearReading("<meta ", 2_100_000, (unclosed) => {
		assert.equal(pageDescription(`<html><head>${unclosed}`), null);
	});
});

test("security: an escape sequence, a null and a lone carriage return are dropped from a description", () => {
	assert.equal(
		pageDescription(
			page(
				og(
					"Buoys cut the\u001b[2J rainfall\u0000 outlook error by a third\r today.",
				),
			),
		),
		"Buoys cut the rainfall outlook error by a third today.",
	);
});

const OG = "From the og tag.";
const META = "From the meta tag.";
const HTTP_EQUIV =
	'<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">';

test.each([
	["og:description first", og(OG) + meta(META), [OG, META]],
	["og:description first when it comes last", meta(META) + og(OG), [OG, META]],
	["no empty og:description", og("") + meta(META), [META]],
	["no blank og:description", og("   \n ") + meta(META), [META]],
	["nothing for a page without one", "", []],
	["nothing for empty ones", og("") + meta("  "), []],
	["no charset tag", `${HTTP_EQUIV}<meta charset="windows-1252">`, []],
	["the text after a charset tag", HTTP_EQUIV + meta(META), [META]],
])("A page's descriptions hold %s", (_what, tags, expected) => {
	assert.deepEqual(pageDescriptions(page(tags)), expected);
});

test.each([
	['<meta content="Same text." property="og:description">', "Same text."],
	["<meta property='og:description' content='Same text.'>", "Same text."],
	['<META PROPERTY="og:description" CONTENT="Same text.">', "Same text."],
	[
		'<meta data-rh="true" property="og:description" content="Same text." />',
		"Same text.",
	],
	['<meta content="Same text." name="description">', "Same text."],
	["<meta name='description' content='Same text.'>", "Same text."],
	['<META NAME="description" CONTENT="Same text.">', "Same text."],
	["<meta name=description content=Unquoted>", "Unquoted"],
	["<meta property=og:description content=Unquoted>", "Unquoted"],
	[og("They're here."), "They're here."],
	[`<meta property='og:description' content='Say "yes".'>`, 'Say "yes".'],
])("A description is read however its tag is written: %s", (tag, expected) => {
	assert.deepEqual(pageDescriptions(page(tag)), [expected]);
});

test.each([
	["a &quot; b", 'a " b'],
	["a &#x27; b", "a ' b"],
	["a &#39; b", "a ' b"],
	["a &apos; b", "a ' b"],
	["a &amp; b", "a & b"],
	["a &lt; b", "a < b"],
	["a &gt; b", "a > b"],
	["a &#8212; b", "a — b"],
	["a &#x2014; b", "a — b"],
	["a &#X2014; b", "a — b"],
	["A user&rsquo;s view &mdash; here&hellip;", "A user’s view — here…"],
	["One&nbsp;two &nbsp; three", "One two three"],
	["\n\t  One\t\ttwo \n\n three  ", "One two three"],
	["Bad &#x110000; reference", "Bad � reference"],
	["AT&T &copy=x", "AT&T &copy=x"],
	["Café crème — l’été, naïve", "Café crème — l’été, naïve"],
	["Write &amp;lt;p&amp;gt;it and &amp;amp;", "Write it and &"],
	[
		"Indonesia&amp;#39;s and Indonesia&amp;rsquo;s &amp;quot;AI&amp;quot; plan &amp;#38; 2 &amp;#60; 3",
		'Indonesia\'s and Indonesia’s "AI" plan & 2 < 3',
	],
])(
	"A description's references and spaces are decoded: %j",
	(written, shown) => {
		assert.deepEqual(pageDescriptions(page(og(written))), [shown]);
	},
);

test.each([
	["Forty buoys.", "[AI Summarized] Forty buoys."],
	["[AI Summarized] Forty buoys.", "[AI Summarized] Forty buoys."],
	[" [AI Summarized]\n  Forty buoys.", "[AI Summarized] Forty buoys."],
	["[ai summarized] Forty.", "[AI Summarized] [ai summarized] Forty."],
	["  \n One\r\ntwo\t\tthree   four\n", "[AI Summarized] One two three four"],
	["", null],
	["   \n\t  ", null],
])("A summary gets the label once and single spaces: %j", (written, shown) => {
	assert.equal(summaryText(written), shown);
});
