import { expect } from "vitest";

function cpuMs(run: () => void) {
	const before = process.threadCpuUsage();
	run();
	const used = process.threadCpuUsage(before);
	return (used.user + used.system) / 1000;
}

const PARTS = 16;

// Same bytes, small or large
export function expectLinearReading(
	unit: string,
	bytes: number,
	read: (page: string) => void,
) {
	const units = Math.ceil(bytes / unit.length / PARTS);
	const small = unit.repeat(units);
	const large = unit.repeat(units * PARTS);
	read(small);
	const inParts = cpuMs(() => {
		for (let part = 0; part < PARTS; part++) read(small);
	});
	const atOnce = cpuMs(() => read(large));

	// Quadratic reading costs 16 times
	expect(atOnce, unit).toBeLessThan(4 * inParts + 50);
}
