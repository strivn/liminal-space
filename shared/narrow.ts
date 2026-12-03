export type JsonObject = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorCode(error: unknown): string | undefined {
	if (isJsonObject(error) && typeof error.code === "string") {
		return error.code;
	}
	return undefined;
}
