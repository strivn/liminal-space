import { el } from "./dom.ts";
import { type IconName, iconSvg } from "./icons.ts";

// Rail control with a name
export function showRailIcon(
	control: HTMLElement,
	icon: IconName,
	name: string,
) {
	control.replaceChildren(
		iconSvg(icon),
		el("span", { class: "rail-label", "aria-hidden": "true" }, name),
	);
	control.setAttribute("aria-label", name);
	control.setAttribute("title", name);
}

export function railButton(kind: string, icon: IconName, name: string) {
	const button = el("button", { type: "button", class: `rail-button ${kind}` });
	showRailIcon(button, icon, name);
	return button;
}

type RailToggle = {
	icon: IconName;
	name: string;
	pressed: () => boolean;
	press: () => void;
};

export function railToggles(toggles: RailToggle[], views: (() => void)[]) {
	const items = toggles.map((toggle) => {
		const button = railButton("toggle", toggle.icon, toggle.name);
		button.addEventListener("click", toggle.press);
		return { toggle: toggle, button: button };
	});
	function showPressed() {
		for (const item of items)
			item.button.setAttribute("aria-pressed", String(item.toggle.pressed()));
	}
	views.push(showPressed);
	showPressed();
	return el(
		"div",
		{ class: "entry__rail-group" },
		...items.map((item) => item.button),
	);
}

export function actionButton(text: string, click: () => void) {
	return el("button", { type: "button", class: "comment-action", click }, text);
}

const ACTION_ICONS = {
	"Collapse all": "chevrons-down-up",
	Reply: "reply",
	Edit: "pencil",
	Delete: "trash-2",
	Save: "check",
	Cancel: "x",
} satisfies Record<string, IconName>;
type ActionName = keyof typeof ACTION_ICONS;

export function withIcon(button: HTMLButtonElement, text: ActionName) {
	button.replaceChildren(iconSvg(ACTION_ICONS[text]), el("span", null, text));
	return button;
}

// A comment or takeaway editor's
export function saveAndCancel(cancel: () => void) {
	return {
		save: withIcon(
			el("button", { type: "submit", class: "comment-editor__save" }),
			"Save",
		),
		cancel: withIcon(
			el("button", {
				type: "button",
				class: "comment-editor__cancel",
				click: cancel,
			}),
			"Cancel",
		),
	};
}

export function iconAction(text: ActionName, click: () => void) {
	return withIcon(actionButton(text, click), text);
}
