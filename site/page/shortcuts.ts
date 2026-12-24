// Keyboard shortcuts

export type ShortcutNeeds = {
	views: { key: string; show: () => void }[];
	highlight: () => boolean;
	comment: () => boolean;
};

function isTypingIn(target: EventTarget | null): boolean {
	return (
		target instanceof Element &&
		(target.closest("input, textarea, select") !== null ||
			(target instanceof HTMLElement && target.isContentEditable))
	);
}

export function listenForShortcuts(needs: ShortcutNeeds): void {
	document.addEventListener("keydown", (event) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.isComposing || event.repeat || event.defaultPrevented) return;
		if (isTypingIn(event.target)) return;
		if (document.querySelector('dialog[open], [role="dialog"]:not([hidden])'))
			return;
		const key = event.key.toUpperCase();
		const view = needs.views.find((one) => one.key === key);
		let acted = false;
		if (view !== undefined) {
			view.show();
			acted = true;
		} else if (key === "H") acted = needs.highlight();
		else if (key === "C") acted = needs.comment();
		// Handled keys are not typed
		if (acted) event.preventDefault();
	});
}
