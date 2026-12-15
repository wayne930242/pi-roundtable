import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ChannelKey } from "pi-roundtable";
import { requireDatabase } from "pi-roundtable/testing";
import type { TaskTurnView } from "../api-types.ts";
import { until } from "./app-fixture.ts";
import { rest } from "./e-host.ts";
import { withTaskDatabase } from "./task-run-database.ts";
import { boot } from "./task-runs-host.ts";

type Stage = "published" | "registered" | "returned";

interface Origin {
	pid: number;
	requestId: string;
	team: string;
	socket: string;
	taskId: string;
	conversationId: string;
	assignmentVersion: number;
	channel: ChannelKey;
}

export const route = ({ taskId, conversationId }: Origin) =>
	`tasks/${taskId}/sessions/${conversationId}`;
export const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});

// Run as a plain Bun script, never a nested test runner with its own database preload.
if (import.meta.main) {
	const [, , team, stage] = process.argv;
	assert(team && process.send && process.connected);
	assert(
		stage === "published" || stage === "registered" || stage === "returned",
	);
	process.once("disconnect", () => process.exit(71));
	setTimeout(() => process.exit(72), 20_000).unref();
	const stop = Promise.withResolvers<unknown>();
	process.once("message", stop.resolve);
	const app = await boot(undefined, undefined, {
		team,
		database: requireDatabase(),
		root: tmpdir(),
	});
	const task = await app.book.change(
		await app.book.create({ title: "Check totals", assignee: "scout" }),
		{ kind: "newSession" },
	);
	const conversationId = task.sessions[0]?.conversationId;
	assert(conversationId && task.status === "open");
	const { assignmentVersion, version } = task;
	const channel: ChannelKey = `agenttask:${conversationId}`;
	const requestId = crypto.randomUUID();
	const run: Origin = {
		pid: process.pid,
		requestId,
		team,
		socket: app.socket,
		taskId: task.id,
		conversationId,
		assignmentVersion,
		channel,
	};
	const published = Promise.withResolvers<void>();
	if (stage === "published") {
		const { forOwner } = app.ledger;
		app.ledger.forOwner = (...args) => {
			app.ledger.forOwner = forOwner;
			const book = forOwner(...args);
			const { startRun } = book;
			book.startRun = async (id) => {
				const handle = await startRun(id);
				published.resolve();
				await stop.promise;
				return handle;
			};
			return book;
		};
	}
	const turn = rest(
		app,
		`${route(run)}/send`,
		post({ version, assignmentVersion, requestId, text: "hold-open" }),
	);
	if (stage === "published") {
		await published.promise;
		assert.equal(app.turns.length, 0);
	} else {
		const complete = await until(async () => app.pending.get(channel));
		assert.deepEqual(
			app.turns.map((r) => r.channel),
			[channel],
		);
		if (stage === "returned") {
			// withTaskRunStatus checks for holds after the model returns, before commit.
			const before = app.holds.length;
			app.checks.set(
				channel,
				stop.promise.then(() => {}),
			);
			app.pending.delete(channel);
			complete({ ok: true, text: "not committed" });
			await until(async () => app.holds.length > before || undefined);
			assert.equal(app.holds.at(-1), channel);
		}
	}
	process.send(run);
	assert.equal(await stop.promise, "stop");
	assert(app.pending.has(channel));
	const unknown = await rest(
		app,
		`${route(run)}/stop`,
		post({ assignmentVersion }),
	);
	assert.deepEqual(await unknown.json(), { stopped: false });
	assert(app.pending.has(channel));
	const response = await rest(
		app,
		`${route(run)}/stop`,
		post({ assignmentVersion, requestId }),
	);
	assert.deepEqual(await response.json(), { stopped: true });
	const receipt = (await (await turn).json()) as TaskTurnView;
	assert.equal(receipt.status, "stopped");
	assert.equal(app.turns.length, 1);
	await app.stop();
	process.exit(0);
}

export async function withOrigin(
	inspect: (
		run: Origin,
		finish: (how: "crash" | "stop") => Promise<void>,
		reopen: () => ReturnType<typeof boot>,
		suspended: (check: () => Promise<void>) => Promise<void>,
	) => Promise<void>,
	stage: Stage = "registered",
) {
	const team = crypto.randomUUID();
	const temp = mkdtempSync(join(tmpdir(), "turn-"));
	try {
		await withTaskDatabase(temp, async (server) => {
			const ready = Promise.withResolvers<Origin>();
			const child = Bun.spawn(
				[process.execPath, "--no-env-file", import.meta.path, team, stage],
				{
					cwd: temp,
					env: {
						TMPDIR: temp,
						HOME: temp,
						ROUNDTABLE_TEST_DATABASE_URL: server.database,
					},
					stdout: "inherit",
					stderr: "inherit",
					ipc: (message: Origin) => ready.resolve(message),
					timeout: 25_000,
				},
			);
			void child.exited.then((code) =>
				ready.reject(new Error(`Task origin exited before dispatch: ${code}`)),
			);
			try {
				const run = await ready.promise;
				assert.equal(run.team, team);
				assert.equal(run.pid, child.pid);
				assert.notEqual(run.pid, process.pid);
				assert.notEqual(run.pid, server.pid);
				assert.equal(dirname(dirname(run.socket)), temp);
				assert.equal(run.channel, `agenttask:${run.conversationId}`);
				await inspect(
					run,
					async (how) => {
						assert.equal(child.exitCode, null);
						assert.equal(child.signalCode, null);
						if (how === "crash") {
							child.kill("SIGKILL");
							await child.exited;
							assert.equal(child.signalCode, "SIGKILL");
						} else {
							child.send("stop");
							assert.equal(await child.exited, 0);
						}
					},
					() =>
						boot(undefined, undefined, {
							team,
							database: server.database,
							root: temp,
						}),
					async (check) => {
						assert.equal(child.exitCode, null);
						assert.equal(child.signalCode, null);
						child.kill("SIGSTOP");
						try {
							await check();
						} finally {
							child.kill("SIGCONT");
						}
					},
				);
			} finally {
				if (child.exitCode === null && !child.signalCode) child.disconnect();
				await child.exited;
			}
		});
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}
