import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { requireDatabase } from "pi-roundtable/testing";
import type { TaskTurnView } from "../api-types.ts";
import { until } from "./app-fixture.ts";
import { rest } from "./e-host.ts";
import { boot } from "./task-runs-host.ts";

interface Origin {
	pid: number;
	team: string;
	socket: string;
	taskId: string;
	conversationId: string;
	assignmentVersion: number;
	channel: string;
}

export const route = ({ taskId, conversationId }: Origin) =>
	`tasks/${taskId}/sessions/${conversationId}`;
export const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});

// Run as a plain Bun script, never a nested test runner with its own database preload.
if (import.meta.main) {
	const team = process.argv[2];
	assert(team && process.send && process.connected);
	process.once("disconnect", () => process.exit(71));
	setTimeout(() => process.exit(72), 20_000).unref();
	const stop = Promise.withResolvers<unknown>();
	process.once("message", stop.resolve);
	const app = await boot(undefined, undefined, team);
	const task = await app.book.change(
		await app.book.create({ title: "Check totals", assignee: "scout" }),
		{ kind: "newSession" },
	);
	const conversationId = task.sessions[0]?.conversationId;
	assert(conversationId && task.status === "open");
	const { assignmentVersion, version } = task;
	const channel = `agenttask:${conversationId}`;
	const run: Origin = {
		pid: process.pid,
		team,
		socket: app.socket,
		taskId: task.id,
		conversationId,
		assignmentVersion,
		channel,
	};
	const turn = rest(
		app,
		`${route(run)}/send`,
		post({ version, assignmentVersion, text: "hold-open" }),
	);
	await until(async () => app.pending.get(channel));
	assert.deepEqual(
		app.turns.map((r) => r.channel),
		[channel],
	);
	process.send(run);
	assert.equal(await stop.promise, "stop");
	assert(app.pending.has(channel));
	const response = await rest(
		app,
		`${route(run)}/stop`,
		post({ assignmentVersion }),
	);
	assert.deepEqual(await response.json(), { stopped: true });
	const receipt = (await (await turn).json()) as TaskTurnView;
	assert.equal(receipt.status, "stopped");
	assert.equal(app.turns.length, 1);
	await app.stop();
	process.exit(0);
}

// Identify the test runner's already running server before creating any process.
async function testServer() {
	const database = requireDatabase();
	const url = new URL(database);
	// CI supplies a disposable service in place of the local preload.
	const ci =
		process.env.GITHUB_ACTIONS === "true" &&
		url.host === "localhost:5432" &&
		url.pathname === "/roundtable_test";
	if (!ci) {
		assert.equal(url.hostname, "127.0.0.1");
		assert(Number(url.port) > 1024 && url.port !== "5432");
		assert.equal(url.pathname, "/postgres");
	}
	const sql = new SQL(database, { max: 1 });
	try {
		const [row] = await sql`SELECT current_setting('data_directory') AS dir,
			split_part(pg_read_file('postmaster.pid'), E'\\n', 1) AS pid`;
		if (!ci) assert.match(row.dir, /\/roundtable-test-pg-[\w-]+\/data$/);
		const pid = Number(row.pid);
		assert(Number.isSafeInteger(pid) && pid > 0);
		return { database, pid };
	} finally {
		await sql.close();
	}
}

export async function withOrigin(
	inspect: (
		run: Origin,
		finish: (how: "crash" | "stop") => Promise<void>,
	) => Promise<void>,
) {
	const server = await testServer();
	const team = crypto.randomUUID();
	const temp = mkdtempSync(join(tmpdir(), "turn-"));
	try {
		const ready = Promise.withResolvers<Origin>();
		const child = Bun.spawn([process.execPath, import.meta.path, team], {
			env: { TMPDIR: temp, ROUNDTABLE_TEST_DATABASE_URL: server.database },
			stdout: "inherit",
			stderr: "inherit",
			ipc: (message: Origin) => ready.resolve(message),
			timeout: 25_000,
		});
		void child.exited.then((code) =>
			ready.reject(new Error(`Task origin exited before dispatch: ${code}`)),
		);
		try {
			const run = await ready.promise;
			assert.equal(run.team, team);
			assert.equal(run.pid, child.pid);
			assert.notEqual(run.pid, process.pid);
			assert.notEqual(run.pid, server.pid);
			assert.equal(run.channel, `agenttask:${run.conversationId}`);
			await inspect(run, async (how) => {
				assert.equal(child.exitCode, null);
				if (how === "crash") {
					child.kill("SIGKILL");
					await child.exited;
					assert.equal(child.signalCode, "SIGKILL");
				} else {
					child.send("stop");
					assert.equal(await child.exited, 0);
				}
			});
		} finally {
			if (child.exitCode === null && !child.signalCode) child.disconnect();
			await child.exited;
		}
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}
