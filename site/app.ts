import { startReloadAtTop } from "./page/contents.ts";
import { start } from "./page/render.ts";

if (typeof document !== "undefined") {
	startReloadAtTop();
	start().catch((error) => {
		console.error("The page couldn't be drawn:", error);
	});
}
