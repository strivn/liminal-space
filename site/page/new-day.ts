import { isDay } from "../../shared/entry-checks.ts";
import { INDEX_PATH, type SiteIndex } from "../../shared/site-data-shape.ts";
import { fetchJson, readIndex, siteFile } from "./data.ts";
import { reloadAtTop } from "./reading-place.ts";

const LOOK_EVERY_MS = 5 * 60 * 1000;

let held = false;

// A tapped reply stays put
export function holdNewDay(): void {
	held = true;
}

export function newestDayOf(index: SiteIndex): string {
	return index.days.find((day) => isDay(day.date))?.date ?? "";
}

async function newestPublished(): Promise<string> {
	const answer = await fetchJson(siteFile(INDEX_PATH));
	const index = answer.status === 200 ? readIndex(answer.json) : null;
	return index === null ? "" : newestDayOf(index);
}

export function loadNewDayOnReturn(
	shown: string,
	isBusy: () => boolean,
	load: () => void = reloadAtTop,
): void {
	// Loading the page looked
	let looked = Date.now();
	const look = async () => {
		if (held || isBusy() || Date.now() - looked < LOOK_EVERY_MS) return;
		looked = Date.now();
		if ((await newestPublished()) <= shown) return;
		// Typing may have started meanwhile
		if (held || isBusy()) looked = 0;
		else load();
	};
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") held = false;
		else look().catch((error) => console.error("New day not loaded:", error));
	});
}
