import type { TagName, TagsChange } from "../../shared/owner-protocol.ts";
import { railToggles } from "./buttons.ts";
import type { IconName } from "./icons.ts";
import { type Sender, sendOrRollBack } from "./owner.ts";
import {
	clearTag,
	copyTags,
	entryTagsOf,
	matchesTags,
	setTag,
	TAG_LABELS,
	TAG_NAMES,
	takeSiteState,
	toggleTag,
} from "./state.ts";
import type { Entry, Tags } from "./types.ts";

const TAG_ICONS: Record<TagName, IconName> = {
	toRead: "library",
	learnFirst: "lightbulb",
};

export type TagBoard = {
	toggles: (entry: Entry) => HTMLElement;
	clear: (id: string, name: TagName) => void;
	labelsOf: (id: string) => string[];
	replace: (fresh: Tags) => void;
};

export function createTagBoard(
	saved: Tags,
	sender: Sender,
	notice: (text: string) => void,
	onChange: () => void,
): TagBoard {
	let tags = copyTags(saved);
	let siteTags = copyTags(saved);
	const views: (() => void)[] = [];
	let presses = 0;
	const lastPress = new Map<string, number>();

	function redraw() {
		for (const showPressed of views) showPressed();
		onChange();
	}

	function send(id: string, name: TagName) {
		const change: TagsChange = {
			id: id,
			tag: name,
			on: matchesTags(tags, id, [name]),
		};
		presses += 1;
		const press = presses;
		const pressKey = `${name} ${id}`;
		lastPress.set(pressKey, press);
		sendOrRollBack(
			sender,
			"tags",
			id,
			change,
			{
				stored: () => setTag(siteTags, id, name, change.on),
				superseded: () => lastPress.get(pressKey) !== press,
				rollBack: () => {
					setTag(tags, id, name, matchesTags(siteTags, id, [name]));
					redraw();
				},
			},
			notice,
			"A tag change not drawn:",
		);
	}

	function replace(fresh: Tags) {
		tags = takeSiteState(
			fresh,
			tags,
			(id) => sender.pending("tags", id),
			entryTagsOf,
		);
		siteTags = copyTags(fresh);
		redraw();
	}

	function toggles(entry: Entry) {
		const tagToggles = TAG_NAMES.map((name) => ({
			icon: TAG_ICONS[name],
			name: TAG_LABELS[name],
			pressed: () => matchesTags(tags, entry.id, [name]),
			press: () => {
				toggleTag(tags, entry.id, name);
				send(entry.id, name);
				redraw();
			},
		}));
		return railToggles(tagToggles, views);
	}

	function clear(id: string, name: TagName) {
		if (!matchesTags(tags, id, [name])) return;
		clearTag(tags, id, name);
		send(id, name);
		redraw();
	}

	function labelsOf(id: string) {
		return TAG_NAMES.filter((name) => matchesTags(tags, id, [name])).map(
			(name) => TAG_LABELS[name],
		);
	}

	return {
		toggles: toggles,
		clear: clear,
		labelsOf: labelsOf,
		replace: replace,
	};
}
