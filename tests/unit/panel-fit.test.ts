// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createPanel, panelFit } from "../../site/page/sheet.ts";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.documentElement.removeAttribute("style");
	document.body.replaceChildren();
});

test("an open side panel moves the reading column left just enough to leave a 16px gap between the entry's buttons and the panel", () => {
	expect(panelFit({ left: 395, right: 1161 }, 920)).toEqual({
		shift: 257,
		narrow: 0,
	});
});

test("when the reading column can't move further left without leaving the window's 16px margin, the side panel narrows it by the rest", () => {
	expect(panelFit({ left: 116, right: 884 }, 640)).toEqual({
		shift: 100,
		narrow: 160,
	});
	expect(panelFit({ left: 16, right: 584 }, 240)).toEqual({
		shift: 0,
		narrow: 360,
	});
});

test("a side panel that already clears the entry's buttons moves and narrows nothing", () => {
	expect(panelFit({ left: 399, right: 1165 }, 1240)).toEqual({
		shift: 0,
		narrow: 0,
	});
});

function openPanel(asSheet: boolean) {
	vi.stubGlobal("visualViewport", null);
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute("open", "");
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute("open");
		this.dispatchEvent(new Event("close"));
	};
	const main = document.createElement("main");
	main.getBoundingClientRect = () => new DOMRect(395, 0, 766, 800);
	document.body.append(main);
	const panel = createPanel({ titleId: "t", title: "T", onClose: () => {} });
	panel.dialog.getBoundingClientRect = () => new DOMRect(920, 0, 360, 800);
	document.body.append(panel.dialog);
	panel.open(asSheet);
	return panel;
}

const root = () => document.documentElement.style;

test("closing the side panel puts the reading column back where it was", () => {
	const panel = openPanel(false);
	expect(root().getPropertyValue("--panel-shift")).toBe("257px");
	expect(root().getPropertyValue("--panel-narrow")).toBe("0px");
	panel.dialog.close();
	expect(root().getPropertyValue("--panel-shift")).toBe("");
	expect(root().getPropertyValue("--panel-narrow")).toBe("");
});

test("an open side panel moves the reading column again when the window is resized", () => {
	const panel = openPanel(false);
	const main = document.querySelector("main") as HTMLElement;
	main.getBoundingClientRect = () => new DOMRect(116, 0, 768, 800);
	panel.dialog.getBoundingClientRect = () => new DOMRect(640, 0, 360, 800);
	window.dispatchEvent(new Event("resize"));
	expect(root().getPropertyValue("--panel-shift")).toBe("100px");
	expect(root().getPropertyValue("--panel-narrow")).toBe("160px");
});

test("a side panel opened as a phone sheet moves and narrows nothing", () => {
	openPanel(true);
	expect(root().getPropertyValue("--panel-shift")).toBe("");
	expect(root().getPropertyValue("--panel-narrow")).toBe("");
});
