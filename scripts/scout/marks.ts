import type { JsonObject } from "../../shared/narrow.ts";
import type { Fail } from "../lib/cli.ts";

export const MARK_OPTIONS = {
	pick: { type: "string" },
	"pick-source": { type: "string" },
	"ad-hoc": { type: "boolean" },
} as const;

type MarkValues = {
	pick?: string | undefined;
	"pick-source"?: string | undefined;
	"ad-hoc"?: boolean | undefined;
};

export function checkPick(pick: string | undefined, fail: Fail): void {
	if (pick !== undefined && pick !== "surprise") {
		fail('--pick accepts only "surprise"');
	}
}

// Fields the options add
export function readMarks(values: MarkValues, fail: Fail): JsonObject {
	const pick = values.pick;
	const pickSource = values["pick-source"];
	checkPick(pick, fail);
	if (pickSource !== undefined && pick === undefined) {
		fail("--pick-source needs --pick surprise");
	}
	if (pickSource !== undefined && !/^https?:\/\/[^\s/]+/.test(pickSource)) {
		fail(`--pick-source must be an http or https URL, got "${pickSource}"`);
	}
	return {
		...(pick !== undefined && { pick: pick }),
		...(pickSource !== undefined && { pick_source: pickSource }),
		...(values["ad-hoc"] === true && { ad_hoc: true }),
	};
}
