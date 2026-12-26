import { iconSvg } from "./icons.ts";

type Listener = (event: Event) => void;
type Attribute = string | null | undefined | Listener;
type Child = Node | string | null | undefined | false;

// A function is a listener
export function el<Tag extends keyof HTMLElementTagNameMap>(
	tag: Tag,
	attrs?: Record<string, Attribute> | null,
	...children: Child[]
) {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(attrs ?? {})) {
		if (typeof value === "function") node.addEventListener(key, value);
		else if (typeof value === "string") node.setAttribute(key, value);
	}
	for (const child of children) if (child) node.append(child);
	return node;
}

export function byId(id: string): HTMLElement {
	const node = document.getElementById(id);
	if (node === null) throw new Error(`index.html has no #${id}`);
	return node;
}

export function pageSelection() {
	const selection = document.getSelection();
	if (selection === null) throw new Error("The page has no selection");
	return selection;
}

export function targetElement(event: Event) {
	const target = event.target;
	if (!(target instanceof Element))
		throw new Error(
			`A ${event.type} event landed on something that isn't an element`,
		);
	return target;
}

// Icon plus word, never colour
export function status(
	kind: "warning" | "danger",
	text: string,
	extraClass = "",
) {
	return el(
		"p",
		{ class: `status status--${kind} ${extraClass}`.trimEnd() },
		iconSvg(kind === "warning" ? "triangle-alert" : "circle-x"),
		el("span", null, text),
	);
}

// Screen readers speak this region
let region: HTMLElement | null = null;
// Last text and its timer
let written = "";
let clearTimer = 0;
// Shown until released
let held: { text: string; control: HTMLElement } | null = null;

export function startStatusRegion(): void {
	region = el("div", { class: "notice", role: "status" });
	document.body.append(region);
	held = null;
}

export const NOTICE_MS = 5000;

// VoiceOver skips repeated messages
export function announce(
	text: string,
	look: "notice" | "quiet",
	ms: number,
): void {
	const holder = region;
	if (holder === null) throw new Error("The status region isn't started");
	let message = text;
	if (message === written) message += " ";
	written = message;
	holder.classList.toggle("notice--quiet", look === "quiet");
	if (look === "notice") holder.replaceChildren(status("warning", message));
	else holder.replaceChildren(message);
	window.clearTimeout(clearTimer);
	clearTimer = window.setTimeout(clearRegion, ms);
}

function clearRegion(): void {
	region?.replaceChildren();
	written = "";
	if (held !== null) showHeld(held);
}

function showHeld(notice: { text: string; control: HTMLElement }): void {
	if (region === null) return;
	written = notice.text;
	region.classList.remove("notice--quiet");
	region.replaceChildren(status("warning", notice.text), notice.control);
}

// A notice with a control
export function hold(text: string, control: HTMLElement): void {
	held = { text: text, control: control };
	window.clearTimeout(clearTimer);
	showHeld(held);
}

export function release(): void {
	if (held === null) return;
	const showing = region?.contains(held.control) === true;
	held = null;
	if (showing) clearRegion();
}

// Only while it still shows
export function withdraw(text: string): void {
	if (written.trimEnd() === text) clearRegion();
}
