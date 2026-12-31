import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { defineBddProject } from "playwright-bdd";

// Scripts reuse compiled code
process.env.NODE_COMPILE_CACHE = fileURLToPath(
	new URL("node_modules/.cache/node-compile-cache", import.meta.url),
);

function scenarios(name: string, tags: string) {
	return defineBddProject({
		name: name,
		features: "features/*.feature",
		steps: "tests/steps/*.ts",
		tags: tags,
	});
}

export default defineConfig({
	workers: process.env.CI ? "50%" : 2,
	fullyParallel: true,
	globalSetup: "./tests/support/global-setup.ts",
	timeout: 60_000,
	use: {
		headless: true,
		actionTimeout: 10_000,
		serviceWorkers: "block",
	},
	projects: [
		{
			...scenarios("chrome", "not @live and not @phone"),
			workers: 1,
			use: {
				...devices["Desktop Chrome"],
				channel: "chrome",
				launchOptions: { chromiumSandbox: true },
			},
		},
		{
			...scenarios("phone", "@phone and not @live"),
			workers: process.env.CI ? 2 : 1,
			use: { ...devices["iPhone 17 Pro Max"] },
		},
	],
});
