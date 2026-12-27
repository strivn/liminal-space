export const MAX_STATEMENTS = 50;
export const MAX_BOUND_VALUES = 100;

export type Row = Record<string, unknown>;
export type Statement = [sql: string, ...values: unknown[]];

export type QueryCost = {
	queries: number;
	rowsRead: number;
	rowsWritten: number;
};

export type Db = {
	run<T = Row>(sql: string, ...values: unknown[]): Promise<D1Result<T>>;
	batch<T = Row>(statements: Statement[]): Promise<D1Result<T>[]>;
};

// Adds each query's cost
export function countedDb(d1: D1Database, cost: QueryCost): Db {
	const prepare = ([sql, ...values]: Statement) =>
		d1.prepare(sql).bind(...values);
	const count = (answer: D1Result<unknown>) => {
		cost.queries += 1;
		cost.rowsRead += answer.meta.rows_read;
		cost.rowsWritten += answer.meta.rows_written;
	};
	return {
		async run<T>(...statement: Statement) {
			const answer = await prepare(statement).all<T>();
			count(answer);
			return answer;
		},
		async batch<T>(statements: Statement[]) {
			const answers = await d1.batch<T>(statements.map(prepare));
			answers.forEach(count);
			if (answers.length < statements.length) {
				throw new Error("D1 answered fewer statements than it was given");
			}
			return answers;
		},
	};
}

export function chunksOf<T>(items: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let start = 0; start < items.length; start += size) {
		chunks.push(items.slice(start, start + size));
	}
	return chunks;
}
