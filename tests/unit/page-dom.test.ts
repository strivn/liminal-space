// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { byId, el } from "../../site/page/dom.ts";

describe("building page elements", () => {
	test("markup in a child string stays text", () => {
		const node = el("p", null, "<img src=x onerror=alert(1)>");
		expect(node.childElementCount).toBe(0);
		expect(node.textContent).toBe("<img src=x onerror=alert(1)>");
	});

	test("a missing attribute or child leaves nothing behind", () => {
		const node = el("p", { title: null, id: undefined }, null, false, "", "a");
		expect(node.outerHTML).toBe("<p>a</p>");
		expect(node.childNodes).toHaveLength(1);
	});

	test("a function listens for its event and adds no attribute", () => {
		const click = vi.fn();
		const button = el("button", { click });
		button.click();
		expect(click).toHaveBeenCalledOnce();
		expect(button.attributes).toHaveLength(0);
	});

	test("asking for an element the page lacks names it", () => {
		expect(() => byId("digests")).toThrow("index.html has no #digests");
	});
});
