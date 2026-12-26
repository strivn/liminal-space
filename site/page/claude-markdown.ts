// Replies and logs from Markdown
import DOMPurify from "dompurify";
import type { RendererObject, TokenizerAndRendererExtension } from "marked";
import { Marked } from "marked";
import { safeUrl } from "./links.ts";

const ALLOWED_TAGS = [
	"p",
	"br",
	"strong",
	"em",
	"code",
	"pre",
	"ul",
	"ol",
	"li",
	"blockquote",
];

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

// Math stays as written
const MATH_PATTERN = /^\$\$[\s\S]+?\$\$|^\$(?!\s)(?:\\.|[^$\\\n])+?(?<!\s)\$/;
const math: TokenizerAndRendererExtension = {
	name: "math",
	level: "inline",
	start: (source) => source.indexOf("$"),
	tokenizer(source) {
		const found = MATH_PATTERN.exec(source);
		if (found === null) return undefined;
		return { type: "math", raw: found[0], text: found[0] };
	},
	renderer: (token) => escapeHtml(token.text),
};

// Drop raw HTML and images
const SAFE_RENDERER: RendererObject = {
	html: (token) => escapeHtml(token.text),
	image: () => "",
};
const replyMarkdown = new Marked({
	extensions: [math],
	renderer: SAFE_RENDERER,
});
// Headings match, links are text
const logMarkdown = new Marked({
	extensions: [math],
	renderer: {
		...SAFE_RENDERER,
		heading({ tokens }) {
			return `<h4>${this.parser.parseInline(tokens)}</h4>\n`;
		},
		link({ href, text, tokens }) {
			const address = escapeHtml(href);
			if (text === href) return address;
			return `${this.parser.parseInline(tokens)} (${address})`;
		},
	},
});

export function renderClaudeMarkdown(text: string): DocumentFragment {
	return render(replyMarkdown, [...ALLOWED_TAGS, "a"], text);
}

export function renderLogMarkdown(text: string): DocumentFragment {
	return render(logMarkdown, [...ALLOWED_TAGS, "h4"], text);
}

function render(
	markdown: Marked,
	allowedTags: string[],
	text: string,
): DocumentFragment {
	const html = markdown.parse(text, { async: false });
	const fragment = DOMPurify.sanitize(html, {
		ALLOWED_TAGS: allowedTags,
		ALLOWED_ATTR: ["href"],
		ALLOW_DATA_ATTR: false,
		ALLOW_ARIA_ATTR: false,
		ALLOWED_URI_REGEXP: /^https?:/i,
		RETURN_DOM_FRAGMENT: true,
	});
	if (fragment === null) {
		const plain = document.createDocumentFragment();
		plain.append(text);
		return plain;
	}
	for (const link of fragment.querySelectorAll("a")) {
		if (safeUrl(link.getAttribute("href")) === null) {
			link.replaceWith(...link.childNodes);
			continue;
		}
		link.setAttribute("rel", "noopener noreferrer");
		link.classList.add("text-link");
		link.draggable = false;
	}
	return fragment;
}
