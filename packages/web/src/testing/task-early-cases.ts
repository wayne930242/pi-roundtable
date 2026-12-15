import { expect, test } from "bun:test";
import type { TaskLedgerView } from "pi-roundtable";
import { until } from "./app-fixture.ts";
import { rest } from "./e-host.ts";
import type { boot } from "./task-runs-host.ts";

const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});

export function earlyCases(current: () => Awaited<ReturnType<typeof boot>>) {
	async function prepare() {
		const app = current();
		const task = await app.book.change(
			await app.book.create({ assignee: "scout", title: "Report" }),
			{ kind: "newSession" },
		);
		const id = task.sessions[0]?.conversationId;
		if (!id) throw new Error("missing session");
		const channel = `agenttask:${id}` as const;
		const request = {
			version: task.version,
			assignmentVersion: task.assignmentVersion,
			requestId: crypto.randomUUID(),
		};
		const path = `tasks/${task.id}/sessions/${id}`;
		const calls = () =>
			app.turns
				.filter((turn) => turn.channel === channel)
				.map((turn) => turn.text);
		return { app, task, id, path, channel, request, calls };
	}

	for (const action of ["send", "start", "resume"]) {
		test(`early admission: Stop during ${action} resolution cancels only the admitted submission`, async () => {
			const { app, task, id, path, request, calls } = await prepare();
			if (action === "resume")
				request.version = (
					await app.book.change(task, { kind: "complete" })
				).version;
			const original = app.ledger.forOwner;
			const release = Promise.withResolvers<void>();
			const reached = Promise.withResolvers<void>();
			app.ledger.forOwner = (...args) => {
				const book = original(...args);
				app.ledger.forOwner = original;
				const resolve = book.resolveSession;
				book.resolveSession = async (key) => {
					const session = await resolve(key);
					if (key === id && session) {
						reached.resolve();
						await release.promise;
					}
					return session;
				};
				return book;
			};
			const sending = rest(
				app,
				`${path}/${action}`,
				post({ ...request, ...(action !== "start" && { text: "old" }) }),
			);
			try {
				await Promise.race([
					reached.promise,
					sending.then((r) => {
						throw new Error(`early response ${r.status}`);
					}),
				]);
				const stop = async (requestId: string) =>
					(
						await rest(
							app,
							`${path}/stop`,
							post({ assignmentVersion: request.assignmentVersion, requestId }),
						)
					).json();
				expect(await stop(crypto.randomUUID())).toEqual({ stopped: false });
				const stopped = await stop(request.requestId);
				const duplicate = await stop(request.requestId);
				release.resolve();
				const response = await sending;
				expect({ stopped, duplicate, calls: calls() }).toEqual({
					stopped: { stopped: true },
					duplicate: { stopped: false },
					calls: [],
				});
				expect(await response.json()).toMatchObject({ status: "stopped" });
			} finally {
				app.ledger.forOwner = original;
				release.resolve();
				await sending;
			}
		});
	}

	for (const change of ["archive and restore", "takeover"]) {
		test(`early admission: queued turn loses authority after ${change}`, async () => {
			const { app, id, path, channel, request, calls } = await prepare();
			const release = Promise.withResolvers<void>();
			const blocker = app.queue.run(channel, () => release.promise);
			const sending = rest(
				app,
				`${path}/send`,
				post({ ...request, text: "old" }),
			);
			try {
				await until(async () => app.queue.size(channel) === 2 || undefined);
				if (change !== "takeover") {
					await app.team.archive(undefined, "scout");
					await app.team.restore("scout");
				}
				const successor =
					change === "takeover" ? await app.book.startRun(id) : undefined;
				release.resolve();
				const response = await sending;
				expect(calls()).toEqual([]);
				expect(response.ok).toBe(false);
				if (successor) expect(await successor.finish(1, "idle")).toBe(true);
				const fresh = await rest(
					app,
					`${path}/send`,
					post({ ...request, requestId: crypto.randomUUID(), text: "fresh" }),
				);
				expect(fresh.status).toBe(200);
				expect(calls()).toEqual(["fresh"]);
			} finally {
				release.resolve();
				await Promise.allSettled([sending, blocker]);
			}
		});
	}

	test("early admission: replay cannot reopen a closed task even with the current revision", async () => {
		const { app, path, task, request, calls } = await prepare();
		expect(
			(await rest(app, `${path}/send`, post({ ...request, text: "first" }))).ok,
		).toBe(true);
		const closed = await app.book.change(task, { kind: "complete" });
		const replay = await rest(
			app,
			`${path}/resume`,
			post({ ...request, version: closed.version, text: "again" }),
		);
		expect(replay.ok).toBe(false);
		expect(await app.book.get(task.id)).toEqual(closed);
		expect(calls()).toEqual(["first"]);
	});

	for (const kind of [
		"spread",
		"inherited",
		"wrapped",
		"prior handle",
		"copied handle",
	]) {
		test(`early admission: ${kind} ledger publisher cannot bypass lease authority`, async () => {
			const { app, id, calls } = await prepare();
			const { startRun, resolveSession } = app.book;
			const copy: Pick<TaskLedgerView, "resolveSession" | "startRun"> =
				kind === "inherited"
					? Object.create(app.book)
					: kind === "spread"
						? { ...app.book }
						: { resolveSession: (key) => resolveSession(key), startRun };
			const original = await startRun(id);
			const successor = await startRun(id);
			copy.startRun = async (key) => {
				if (kind === "prior handle") return original;
				if (kind === "copied handle") return { ...original };
				const own = await startRun(key);
				await startRun(key);
				return own;
			};
			const handle = await app.team.taskConversation?.(app.speaker, copy, id);
			if (!handle) throw new Error("missing conversation");
			await expect(handle.run("old")).rejects.toThrow();
			expect(calls()).toEqual([]);
			expect(await successor.finish(1, "idle")).toBe(true);
		});
	}
}
