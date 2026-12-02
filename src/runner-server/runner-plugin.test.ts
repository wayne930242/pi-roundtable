import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runnerPlugin } from "../core/builtin/runner.ts";
import {
	encodeFrame,
	FrameReader,
	workspaceDirOf,
} from "../core/runner/protocol.ts";
import {
	RunnerClient,
	type RunnerDriver,
	type RunnerStream,
} from "../core/runner/runner-client.ts";
import { runnerHoldContext } from "../core/runner/runner-holds.ts";
import { runnerSettings, runnerWorkspace } from "../core/runner/settings.ts";
import { testPlugin } from "../testing.ts";
import { RunnerServer } from "./server.ts";
import { unprivilegedHost } from "./testing/unprivileged-host.ts";

const DAY = 24 * 60 * 60_000;
const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0).reverse()) await stop();
});

/** A driver whose streams reach `server` in memory, as a socket would. */
function memoryDriver(server: RunnerServer): RunnerDriver {
	return {
		target: "memory",
		connect: async () => {
			const reader = new FrameReader();
			let data: ((chunk: Uint8Array) => void) | undefined;
			let close: ((reason?: string) => void) | undefined;
			const conn = server.connect({
				send: (frame) => data?.(Buffer.from(encodeFrame(frame))),
				close: () => close?.(),
			});
			const stream: RunnerStream = {
				write: (text) => {
					for (const value of reader.push(Buffer.from(text)))
						conn.receive(value);
				},
				end: () => {
					conn.closed();
					close?.();
				},
				onData: (listener) => {
					data = listener;
				},
				onClose: (listener) => {
					close = listener;
				},
			};
			return { stream };
		},
	};
}

async function runner() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "runner-plugin-")));
	let now = Date.now();
	const server = await RunnerServer.open({
		workspaces: root,
		host: unprivilegedHost(),
		now: () => now,
	});
	stops.push(() => rmSync(root, { recursive: true, force: true }));
	return {
		root,
		driver: memoryDriver(server),
		advance: (ms: number) => {
			now += ms;
		},
	};
}

const SETTINGS = runnerSettings({
	driver: "socket",
	socket: "/s/runner.sock",
	keepDays: 30,
});

describe("the runner plugin", () => {
	test("refuses to set up without the host's runner setting", async () => {
		const error = await testPlugin(runnerPlugin({ dataDir: "/srv" })).catch(
			(e: unknown) => e,
		);
		expect((error as Error).message).toContain(
			"plugin runner: setup failed: the runner plugin needs the host's runner setting (environment.runner)",
		);
	});

	test("checks its driver at start, and removes the workspaces idle past keepDays", async () => {
		const { root, driver, advance } = await runner();
		const dir = workspaceDirOf("old", root);
		const client = new RunnerClient(driver);
		await client.mkdir("old", dir);
		client.end();
		expect(existsSync(dir)).toBe(true);
		advance(31 * DAY);
		const checked: string[] = [];
		const result = await testPlugin(
			runnerPlugin({
				dataDir: "/srv",
				start: (settings) => ({
					driver,
					check: async () => void checked.push(settings.driver),
				}),
			}),
			{ env: { runner: SETTINGS } },
		);
		stops.push(() => result.stop());
		expect(checked).toEqual(["socket"]);
		for (let i = 0; i < 100 && existsSync(dir); i++) await Bun.sleep(10);
		expect(existsSync(dir)).toBe(false);
	});

	test("links the runner-shell rule, which holds only a runner session's calls", async () => {
		const { driver } = await runner();
		const result = await testPlugin(
			runnerPlugin({
				dataDir: "/srv",
				start: () => ({ driver, check: async () => undefined }),
			}),
			{ env: { runner: SETTINGS } },
		);
		stops.push(() => result.stop());
		const place = runnerWorkspace("web:c1");
		expect(
			result.holds("bash", { command: "sudo ls" }, runnerHoldContext(place)),
		).toContain("in the runner");
		expect(
			result.holds("bash", { command: "sudo ls" }, { workspace: "/srv/work" }),
		).toBeUndefined();
	});
});
