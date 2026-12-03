// Guard checks for fulltext.sh
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { basename, dirname, join, resolve, sep } from "node:path";
import { FetchRefused, publicAddress } from "../../lib/public-address.ts";

const USAGE =
	"usage: node scripts/scout/web/fetch-guard.ts url <url> | folder <dir>";

function refuse(reason: string): never {
	console.error(reason);
	process.exit(1);
}

async function checkUrl(text: string) {
	let checked: { address: string; port: string } | null;
	try {
		checked = await publicAddress(text);
	} catch (error) {
		if (error instanceof FetchRefused) {
			refuse(error.message);
		}
		throw error;
	}
	if (checked === null) {
		return;
	}
	// Pin curl to checked address
	let address = checked.address;
	if (isIP(address) === 6) {
		address = `[${address}]`;
	}
	console.log(`::${address}:${checked.port}`);
}

function realPathOf(folder: string) {
	let existing = resolve(folder);
	const rest = [];
	while (!existsSync(existing)) {
		rest.unshift(basename(existing));
		existing = dirname(existing);
	}
	return join(realpathSync(existing), ...rest);
}

function systemTemp() {
	if (process.platform === "darwin") {
		return "/private/tmp";
	}
	return "/tmp";
}

function temporaryRoots() {
	const roots = [realPathOf(systemTemp())];
	if (process.env.TMPDIR) {
		roots.push(realPathOf(process.env.TMPDIR));
	}
	if (process.platform === "darwin") {
		const userTemp = execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], {
			encoding: "utf8",
		}).trim();
		if (userTemp !== "") {
			roots.push(realPathOf(userTemp));
		}
	}
	return roots;
}

function checkFolder(folder: string) {
	const real = realPathOf(folder);
	for (const root of temporaryRoots()) {
		if (real === root || real.startsWith(root.replace(/\/+$/, "") + sep)) {
			console.log(real);
			return;
		}
	}
	const refusal = `"${folder}" is not inside TMPDIR or ${systemTemp()}`;
	if (real === resolve(folder)) {
		refuse(refusal);
	}
	refuse(`${refusal}: it resolves to ${real}`);
}

if (import.meta.main) {
	const [command, value] = process.argv.slice(2);
	if (command === "url" && value) {
		await checkUrl(value);
	} else if (command === "folder" && value) {
		checkFolder(value);
	} else {
		refuse(USAGE);
	}
}
