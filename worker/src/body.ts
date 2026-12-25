export async function readBody(
	request: Request,
	maxBytes: number,
): Promise<Uint8Array | null> {
	const declared = Number(request.headers.get("Content-Length") || "0");
	if (declared > maxBytes) {
		return null;
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	// Leaving the loop cancels it
	for await (const chunk of request.body ?? []) {
		total += chunk.byteLength;
		if (total > maxBytes) {
			return null;
		}
		chunks.push(chunk);
	}
	return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

export function jsonOf(bytes: Uint8Array): unknown {
	const text = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: false,
	}).decode(bytes);
	return JSON.parse(text);
}
