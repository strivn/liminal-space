// What Discuss and Talk about it type into a new chat for each kind of entry (site/page/text.ts).
import { expect, test } from "vitest";
import {
	discussLink,
	discussText,
	referenceText,
	talkLink,
} from "../../site/page/text.ts";

const entry = (type: string) => ({
	id: `url:https://example.com/${type}`,
	type: type,
	title: "A title",
	url: `https://example.com/${type}`,
});

test.each([
	["paper", "paper"],
	["news", "news item"],
	["article", "article"],
	["report", "report"],
])('the Discuss text calls a %s entry a "%s"', (type, name) => {
	expect(discussText(entry(type))).toContain(
		`discuss this ${name}. Read it first in full.`,
	);
});

test('the Discuss text calls an entry of an unknown type an "entry"', () => {
	expect(discussText(entry("podcast"))).toContain(
		"discuss this entry. Read it first in full.",
	);
});

test("the Discuss text asks the chat to look the entry up through the liminal space connector when it's available", () => {
	expect(discussText(entry("news"))).toContain(
		"Read it first in full. If the liminal space connector is available, look this news item up there too, to see " +
			"my comments and takeaways on it. When we're done,",
	);
});

test("Talk about it opens a new ChatGPT chat holding the same text Discuss gives, in the same link form", () => {
	const paper = entry("paper");
	expect(talkLink(paper)).toBe(
		`https://chatgpt.com/?q=${encodeURIComponent(discussText(paper))}`,
	);
	expect(discussLink(paper)).toBe(
		`https://claude.ai/new?q=${encodeURIComponent(discussText(paper))}`,
	);
	expect(new URL(talkLink(paper)).searchParams.get("q")).toBe(
		discussText(paper),
	);
});

test("a title's line breaks and control characters become single spaces in the copied reference and the chat prompt", () => {
	const messy = {
		...entry("paper"),
		title: "First\r\n\nline\u0000\u0007 second\t\tpart  end",
	};
	const clean = "First line second part end; ID/DOI:";
	expect(referenceText(messy)).toContain(clean);
	expect(referenceText(messy)).not.toMatch(/[\p{Cc}]/u);
	const prompt = new URL(discussLink(messy)).searchParams.get("q") ?? "";
	expect(prompt.startsWith(clean)).toBe(true);
	expect(prompt.split("\n\n")[0]).toBe(referenceText(messy));
	expect(new URL(talkLink(messy)).searchParams.get("q")).toBe(prompt);
});
