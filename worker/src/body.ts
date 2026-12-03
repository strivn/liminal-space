export async function readBody(
	request: Request,
	maxBytes: number,
): Promise<Uint8Array | null> {
	const declared = Number(request.headers.get("Content-Length") || "0");
	if (declared > maxBytes) {
		return null;
	}
	if (request.body === null) {
		return new Uint8Array(0);
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	const reader = request.body.getReader();
	while (true) {
		// biome-ignore lint/performance/noAwaitInLoops: a stream gives its chunks one after another
		const chunk = await reader.read();
		if (chunk.done) {
			break;
		}
		total += chunk.value.byteLength;
		if (total > maxBytes) {
			await reader.cancel();
			return null;
		}
		chunks.push(chunk.value);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

export function jsonOf(bytes: Uint8Array): unknown {
	const text = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: false,
	}).decode(bytes);
	return JSON.parse(text);
}
