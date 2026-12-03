export const MAX_STATEMENTS = 50;
export const MAX_BOUND_VALUES = 100;

export type QueryCost = { rowsRead: number; rowsWritten: number };

type CostLog = { queries: number; rowsRead: number; rowsWritten: number };

export function counter(log: CostLog) {
	return (cost: QueryCost) => {
		log.queries += 1;
		log.rowsRead += cost.rowsRead;
		log.rowsWritten += cost.rowsWritten;
	};
}

export async function runBatch<T = Record<string, unknown>>(
	db: D1Database,
	statements: D1PreparedStatement[],
	count: (cost: QueryCost) => void,
): Promise<D1Result<T>[]> {
	const answers = await db.batch<T>(statements);
	for (const answer of answers) {
		count({
			rowsRead: answer.meta.rows_read,
			rowsWritten: answer.meta.rows_written,
		});
	}
	return answers;
}

export async function countOne<T>(
	running: Promise<D1Result<T>>,
	count: (cost: QueryCost) => void,
): Promise<D1Result<T>> {
	const answer = await running;
	count({
		rowsRead: answer.meta.rows_read,
		rowsWritten: answer.meta.rows_written,
	});
	return answer;
}
