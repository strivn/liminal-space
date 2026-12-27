import type { RequestLog } from "./cloud.ts";
import { noCost } from "./counted-db.ts";

export function newLog(method: string, path: string): RequestLog {
	return { method: method, path: path, status: 0, ...noCost() };
}
