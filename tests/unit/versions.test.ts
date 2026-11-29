// A paper's published and preprint versions (scripts/scout/web/versions.ts).
import { describe, test } from "vitest";

describe("the published version", () => {
	test.todo("a published DOI paper's PDF is the PDF link Crossref lists");
	test.todo(
		"a published PDF is read from the page's citation_pdf_url when Crossref lists none",
	);
	test.todo(
		"an SSRN preprint gets the published version OpenAlex lists from a journal or a repository",
	);
	test.todo(
		"a Crossref type of posted-content marks a DOI paper as a preprint",
	);
});

describe("the preprint", () => {
	test.todo("an SSRN preprint's PDF is built from its abstract id");
	test.todo(
		"a published DOI paper gets the arXiv or SSRN preprint OpenAlex lists",
	);
});

describe("checks", () => {
	test.todo(
		"a version is linked only when its title and first author's surname match the paper's",
	);
	test.todo(
		"a page that refuses or times out leaves the paper's versions as they were",
	);
	test.todo(
		"an address that is not https, or names this machine or a private network, is never stored",
	);
	test.todo(
		"a stored paper gets the versions it lacks through the push's fill",
	);
});
