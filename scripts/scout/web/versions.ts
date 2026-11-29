// Find papers' published and preprint versions.
// Usage: node scripts/scout/web/versions.ts <digests file>         today's papers
//        node scripts/scout/web/versions.ts <digests file> --all   every paper missing a version
import type { JsonObject } from "../../../shared/narrow.ts";

// A preprint server's copy of a paper.
export type Preprint = {
	server: string;
	url: string;
	pdf?: string;
};

// What was found for one paper; each field only when found.
export type Versions = {
	camera_ready?: { url: string; venue: string; from: string; doi?: string };
	camera_ready_pdf?: string;
	preprint?: Preprint;
};

// One paper's versions, from Crossref, OpenAlex and the versions' own pages.
export async function findVersions(_entry: JsonObject): Promise<Versions> {
	throw new Error("not implemented");
}

if (import.meta.main) {
	throw new Error("not implemented");
}
