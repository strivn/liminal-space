import { el } from "./dom.ts";
import { keyboardInset } from "./phone.ts";

function isInside(box: DOMRect, x: number, y: number): boolean {
	return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

// Compares positions, not click target
export function closeOnPressOutside(dialog: HTMLDialogElement): void {
	let pressedOutside = false;
	document.addEventListener(
		"pointerdown",
		(event) => {
			if (!dialog.open) return;
			pressedOutside = !isInside(
				dialog.getBoundingClientRect(),
				event.clientX,
				event.clientY,
			);
		},
		true,
	);
	dialog.addEventListener("click", (event) => {
		const releasedOutside = !isInside(
			dialog.getBoundingClientRect(),
			event.clientX,
			event.clientY,
		);
		if (event.target === dialog && pressedOutside && releasedOutside)
			dialog.close();
		pressedOutside = false;
	});
}

export type KeyboardFit = { start: () => void; stop: () => void };

export function keyboardFit(sheet: HTMLElement): KeyboardFit {
	function fit() {
		const viewport = window.visualViewport;
		if (viewport === null) return;
		const inset = keyboardInset(
			window.innerHeight,
			viewport.height,
			viewport.offsetTop,
		);
		sheet.style.setProperty("--keyboard-inset", `${inset}px`);
	}
	function start() {
		if (window.visualViewport === null) return;
		window.visualViewport.addEventListener("resize", fit);
		window.visualViewport.addEventListener("scroll", fit);
	}
	function stop() {
		if (window.visualViewport !== null) {
			window.visualViewport.removeEventListener("resize", fit);
			window.visualViewport.removeEventListener("scroll", fit);
		}
		sheet.style.removeProperty("--keyboard-inset");
	}
	return { start: start, stop: stop };
}

export type PanelFit = { shift: number; narrow: number };

const PANEL_GAP = 16;

export function panelFit(
	column: { left: number; right: number },
	panelLeft: number,
): PanelFit {
	const overlap = Math.max(0, column.right + PANEL_GAP - panelLeft);
	const shift = Math.min(overlap, Math.max(0, column.left - PANEL_GAP));
	return { shift: shift, narrow: overlap - shift };
}

function fitBesidePanel(dialog: HTMLDialogElement) {
	const root = document.documentElement.style;
	root.removeProperty("--panel-shift");
	root.removeProperty("--panel-narrow");
	if (!dialog.open || dialog.classList.contains("comment-panel--sheet")) return;
	const column = document.querySelector("main:not([hidden])");
	if (column === null) return;
	const fit = panelFit(
		column.getBoundingClientRect(),
		dialog.getBoundingClientRect().left,
	);
	root.setProperty("--panel-shift", `${fit.shift}px`);
	root.setProperty("--panel-narrow", `${fit.narrow}px`);
}

export type Panel = {
	dialog: HTMLDialogElement;
	body: HTMLElement;
	handle: HTMLElement;
	closeButton: HTMLButtonElement;
	open: (asSheet: boolean) => void;
};

export function createPanel(options: {
	titleId: string;
	title: string;
	extraClass?: string;
	onClose: () => void;
}): Panel {
	const body = el("div", { class: "comment-panel__body" });
	const handle = el("div", {
		class: "comment-panel__handle",
		"aria-hidden": "true",
	});
	const closeButton = el(
		"button",
		{ type: "button", class: "comment-panel__close", "aria-label": "Close" },
		"×",
	);
	let dialogClass = "comment-panel";
	if (options.extraClass !== undefined)
		dialogClass = `comment-panel ${options.extraClass}`;
	const dialog = el(
		"dialog",
		{ class: dialogClass, "aria-labelledby": options.titleId },
		el(
			"div",
			{ class: "comment-panel__inner", tabindex: "-1" },
			handle,
			el(
				"div",
				{ class: "comment-panel__head" },
				el("h2", { id: options.titleId }, options.title),
				closeButton,
			),
			body,
		),
	);
	const keyboard = keyboardFit(dialog);
	const refit = () => fitBesidePanel(dialog);
	closeButton.addEventListener("click", () => dialog.close());
	closeOnPressOutside(dialog);
	dialog.addEventListener("close", () => {
		keyboard.stop();
		window.removeEventListener("resize", refit);
		fitBesidePanel(dialog);
		body.replaceChildren();
		options.onClose();
	});
	function open(asSheet: boolean) {
		dialog.classList.toggle("comment-panel--sheet", asSheet);
		if (dialog.open) return;
		if (asSheet) keyboard.start();
		dialog.showModal();
		fitBesidePanel(dialog);
		window.addEventListener("resize", refit);
	}
	return {
		dialog: dialog,
		body: body,
		handle: handle,
		closeButton: closeButton,
		open: open,
	};
}
