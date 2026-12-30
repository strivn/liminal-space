import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/unit/**/*.test.ts"],
		// Scripts reuse compiled code
		env: {
			NODE_COMPILE_CACHE: fileURLToPath(
				new URL("node_modules/.cache/node-compile-cache", import.meta.url),
			),
		},
		// Matches script run limit
		testTimeout: 60000,
		// GitHub keeps the default
		...(process.env.CI ? {} : { maxWorkers: 5 }),
	},
});
