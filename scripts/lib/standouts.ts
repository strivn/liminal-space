import { dirname, join } from "node:path";

export type StandoutRow = { entry: unknown; date: string; note: string };

export function standoutsPath(digestsFile: string): string {
	return join(dirname(digestsFile), "digests.standouts.json");
}
