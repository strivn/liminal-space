// Keys that switch views and act on a selection

export type ShortcutNeeds = {
	views: { key: string; show: () => void }[];
	highlight: () => boolean;
	comment: () => boolean;
};

export function listenForShortcuts(_needs: ShortcutNeeds): void {
	throw new Error("listenForShortcuts is not built yet");
}
