import { errorCode } from "../../shared/narrow.ts";

export function failureReason(error: unknown): string | undefined {
	if (!(error instanceof Error)) {
		return undefined;
	}
	if (!error.cause) {
		return error.message;
	}
	let causeMessage: string | undefined;
	if (error.cause instanceof Error) {
		causeMessage = error.cause.message;
	}
	return errorCode(error.cause) || causeMessage || error.message;
}

export function fetchProblem(error: unknown, timeoutMs: number): string {
	if (error instanceof Error && error.name === "TimeoutError") {
		return `gave no answer within ${timeoutMs / 1000} seconds`;
	}
	return `could not be reached (${failureReason(error)})`;
}
