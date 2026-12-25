import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENTS, PluginError, type RoundtablePlugin } from "pi-roundtable";
import type { OwnerApp } from "./app/app.ts";
import { type AssetBundle, loadAssets } from "./assets.ts";
import { loadSessionKey } from "./auth/session-key.ts";
import { guestListener } from "./guests/door.ts";
import type { ResolvedOptions } from "./options.ts";
import { teamOf } from "./pocket/access.ts";
import { sweepGuests } from "./space/guests/session-store.ts";

type Context = Parameters<RoundtablePlugin["setup"]>[0];

function guestAssets(consoleDir: string): AssetBundle {
	const dir = join(dirname(consoleDir), "dist-guest");
	const incomplete = () =>
		new PluginError(
			`The guest page in ${dir} is missing or incomplete; run \`bun run build\` in the web package.`,
		);
	let assets: AssetBundle;
	try {
		assets = loadAssets(dir);
	} catch {
		throw incomplete();
	}
	if (realpathSync(consoleDir) === realpathSync(dir))
		throw new PluginError(
			"spaces.guests needs its own page, outside the console assets",
		);
	const present = (file: string) => !!assets.get(file)?.body.byteLength;
	if (
		!present("index.html") ||
		!present("theme-init.js") ||
		![...assets.keys()].some(
			(file) => /^assets\/[^/]+\.js$/.test(file) && present(file),
		)
	)
		throw incomplete();
	const html = new TextDecoder().decode(assets.get("index.html")?.body);
	for (const [, file] of html.matchAll(
		/(?:src|href)=["'](?:\.?\/)?(assets\/[^"'?#]+)/g,
	))
		if (file && !present(file)) throw incomplete();
	return assets;
}

/** The host wires two separate listeners. Nothing from the console directory is served to a guest. */
export function guestEntry(
	settings: ResolvedOptions,
	context: Context,
	app: OwnerApp | undefined,
) {
	const options = settings.spaces?.guests;
	if (!options) return;
	const address = context.listener(options.listener);
	const main = context.listener(settings.listener);
	if (
		!address ||
		!("socketPath" in address) ||
		(main &&
			"socketPath" in main &&
			resolve(main.socketPath) === resolve(address.socketPath))
	)
		throw new PluginError(
			"spaces.guests needs a separate Unix socket listener",
		);
	if (!app?.spaces)
		throw new PluginError("spaces.guests needs an active Space service");
	const sql = context.database();
	const { logger } = context;
	const consoleDir =
		settings.assetDir ?? fileURLToPath(new URL("../dist/", import.meta.url));
	const assets = guestAssets(consoleDir);
	const key = loadSessionKey(
		settings.dataDir,
		logger,
		options.keyFile ?? "guest.key",
	);
	const route = guestListener({
		options,
		desk: app.spaces.guestDesk(),
		key,
		assets,
		logger,
		presentation: {
			look: settings.look,
			locale: settings.presentation?.locale ?? "zh-TW",
			timeZone: context.env.timeZone ?? "UTC",
		},
	});
	let timer: ReturnType<typeof setInterval> | undefined;
	const agents = context.services.get(AGENTS);
	const sweep = () =>
		sweepGuests(sql, teamOf({ agents }) ?? "").catch(() =>
			logger.warn("guest entry: session cleanup failed"),
		);
	return {
		route,
		async start() {
			const [collision] =
				await sql`SELECT 1 FROM principals WHERE id LIKE 'guest:%' LIMIT 1`;
			if (collision)
				throw new PluginError(
					"spaces.guests reserves the guest: prefix; a principal uses it",
				);
			await sweep();
			timer = setInterval(sweep, 86_400_000);
		},
		stop() {
			clearInterval(timer);
		},
	};
}
