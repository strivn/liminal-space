// Program, since jsdom's URL differs
import { readFileSync } from "node:fs";
import { studyFiles } from "../../scripts/deploy/build-site.ts";

const files = studyFiles(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(Object.fromEntries(files)));
