import { workerModule } from "./owner-worker.ts";

export type QueryCost = {
	queries: number;
	rowsRead: number;
	rowsWritten: number;
};

export type CountedDb = {
	run(sql: string, ...values: unknown[]): Promise<unknown>;
	batch(statements: [string, ...unknown[]][]): Promise<unknown[]>;
};

const d1Module = await workerModule<{
	countedDb(d1: unknown, cost: QueryCost): CountedDb;
}>("d1.ts");

export function noCost(): QueryCost {
	return { queries: 0, rowsRead: 0, rowsWritten: 0 };
}

// The Worker's own database wrapper
export function countedDb(d1: unknown, cost = noCost()): CountedDb {
	return d1Module.countedDb(d1, cost);
}
