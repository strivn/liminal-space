const IPV4_RANGES: [string, number][] = [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.168.0.0", 16],
	// Reserved and benchmark ranges
	["192.0.0.0", 24],
	["198.18.0.0", 15],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
	// Azure WireServer
	["168.63.129.16", 32],
];
const IPV6_RANGES: [string, number][] = [
	["::", 128],
	["::1", 128],
	["fc00::", 7],
	["fe80::", 10],
	// IPv6 forms embedding IPv4
	["::", 96],
	["64:ff9b::", 96],
	["2002::", 16],
	["fec0::", 10],
	// Multicast
	["ff00::", 8],
	// Teredo tunnels
	["2001::", 32],
];

function ipv4Bytes(text: string): number[] | null {
	const parts = text.split(".");
	if (parts.length !== 4) {
		return null;
	}
	const bytes: number[] = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part) || Number(part) > 255) {
			return null;
		}
		bytes.push(Number(part));
	}
	return bytes;
}

function ipv6Groups(text: string): number[] | null {
	if (text === "") {
		return [];
	}
	const parts = text.split(":");
	const groups: number[] = [];
	for (let k = 0; k < parts.length; k++) {
		const part = parts[k] || "";
		const isLast = k === parts.length - 1;
		const ipv4 = ipv4Bytes(part);
		if (isLast && ipv4 !== null) {
			groups.push((ipv4[0] || 0) * 256 + (ipv4[1] || 0));
			groups.push((ipv4[2] || 0) * 256 + (ipv4[3] || 0));
		} else if (/^[0-9a-f]{1,4}$/i.test(part)) {
			groups.push(Number.parseInt(part, 16));
		} else {
			return null;
		}
	}
	return groups;
}

function ipv6Bytes(text: string): number[] | null {
	const address = text.split("%")[0] || "";
	const halves = address.split("::");
	if (halves.length > 2) {
		return null;
	}
	const head = ipv6Groups(halves[0] || "");
	let groups: number[] | null = head;
	if (halves.length === 2) {
		// Expand :: into zero groups
		const tail = ipv6Groups(halves[1] || "");
		if (head === null || tail === null || head.length + tail.length > 7) {
			return null;
		}
		const zeros: number[] = new Array(8 - head.length - tail.length).fill(0);
		groups = head.concat(zeros, tail);
	}
	if (groups === null || groups.length !== 8) {
		return null;
	}
	const bytes: number[] = [];
	for (const group of groups) {
		bytes.push(Math.floor(group / 256), group % 256);
	}
	return bytes;
}

function sharesPrefix(address: number[], range: number[], prefix: number) {
	for (let bit = 0; bit < prefix; bit++) {
		const byte = Math.floor(bit / 8);
		const mask = 128 >> (bit % 8);
		if (((address[byte] || 0) & mask) !== ((range[byte] || 0) & mask)) {
			return false;
		}
	}
	return true;
}

function inRanges(
	address: number[],
	ranges: [string, number][],
	parse: (text: string) => number[] | null,
) {
	return ranges.some((range) => {
		const start = parse(range[0]);
		return start !== null && sharesPrefix(address, start, range[1]);
	});
}

export function isLocalAddress(text: string): boolean {
	const ipv4 = ipv4Bytes(text);
	if (ipv4 !== null) {
		return inRanges(ipv4, IPV4_RANGES, ipv4Bytes);
	}
	const ipv6 = ipv6Bytes(text);
	if (ipv6 === null) {
		return false;
	}
	if (inRanges(ipv6, IPV6_RANGES, ipv6Bytes)) {
		return true;
	}
	// IPv4-mapped IPv6 address
	const isMapped =
		ipv6.slice(0, 10).every((byte) => byte === 0) &&
		ipv6[10] === 255 &&
		ipv6[11] === 255;
	return isMapped && inRanges(ipv6.slice(12), IPV4_RANGES, ipv4Bytes);
}

export function isLocalHost(hostname: string): boolean {
	const host = hostname
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.$/, "");
	if (host === "localhost" || host.endsWith(".localhost")) {
		return true;
	}
	return isLocalAddress(host);
}
