import { expect, test } from "bun:test";
import type { TaskLedgerView, TaskRunLease } from "pi-roundtable";
import { rest } from "./e-host.ts";
import type { boot } from "./task-runs-host.ts";

/** Pause one HTTP request, preserving the view and lease identities used by the history writer. */
function interrupt(book: TaskLedgerView, at: "publication" | "lookup") {
	const reached = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const { startRun, resolveSession, get } = book;
	let published = false;
	let resolved = false;
	book.startRun = async (key) => {
		const lease = await startRun(key);
		published = true;
		if (at === "publication") {
			reached.resolve();
			await resume.promise;
		}
		return lease;
	};
	book.resolveSession = async (key) => {
		const session = await resolveSession(key);
		if (published) resolved = true;
		return session;
	};
	book.get = async (key) => {
		const task = await get(key);
		// The core reads the revision after the final live assignment lookup.
		if (at === "lookup" && resolved) {
			reached.resolve();
			await resume.promise;
		}
		return task;
	};
	return { reached: reached.promise, resume: resume.resolve };
}

export function taskLeaseCases(
	current: () => Awaited<ReturnType<typeof boot>>,
	onBook: (visit: (book: TaskLedgerView) => void) => void,
) {
	for (const published of [false, true]) {
		test(`HTTP Stop cancels the saved request ${published ? "after" : "before"} publication without touching another owner`, async () => {
			const app = current();
			const task = await app.book.change(
				await app.book.create({ assignee: "scout" }),
				{ kind: "newSession" },
			);
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing session");
			const path = `tasks/${task.id}/sessions/${id}`;
			const { assignmentVersion, version } = task;
			const requestId = crypto.randomUUID();
			const reached = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			onBook((book) => {
				const start = book.startRun;
				book.startRun = async (key) => {
					const lease = published ? await start(key) : undefined;
					reached.resolve();
					await release.promise;
					return lease ?? start(key);
				};
			});
			const before = app.turns.length;
			const saved = rest(app, `${path}/send`, {
				method: "POST",
				body: JSON.stringify({
					assignmentVersion,
					version,
					requestId,
					text: "keep this",
				}),
			});
			try {
				await Promise.race([
					reached.promise,
					saved.then((r) => {
						throw new Error(`early response ${r.status}`);
					}),
				]);
				const stop = (target: string, who = "owner") =>
					rest(app, `${path}/stop`, {
						method: "POST",
						who,
						body: JSON.stringify({ assignmentVersion, requestId: target }),
					});
				expect((await stop(requestId, "other")).status).toBe(404);
				expect(await (await stop(crypto.randomUUID())).json()).toEqual({
					stopped: false,
				});
				expect(await (await stop(requestId)).json()).toEqual({ stopped: true });
				release.resolve();
				expect(await (await saved).json()).toMatchObject({ status: "stopped" });
				expect(
					(await app.book.history(id))?.messages.map((m) => m.text),
				).toEqual(["keep this"]);
				expect(app.turns).toHaveLength(before);
				expect(
					(await app.book.statusCards()).find((c) => c.conversationId === id)
						?.status,
				).toBe(published ? "stopped" : undefined);
			} finally {
				release.resolve();
				await saved;
			}
		});
	}

	for (const [action, change] of [
		["send", "restore"],
		["start", "restore"],
		["send", "takeover"],
	] as const) {
		for (const race of [false, true]) {
			const at = change === "restore" ? "publication" : "lookup";
			const expected = race ? "vetoes" : "allows";
			test(`${action}: ${change} ${race ? "" : "control "}at ${at} ${expected} runtime dispatch`, async () => {
				const app = current();
				const { team, speaker, book } = app;
				const name = `${action}-${change}-${race ? "race" : "control"}`;
				await team.createAgent(speaker, {
					name,
					displayName: "Worker",
					prompt: "Read the task.",
				});
				const task = await book.change(
					await book.create({ assignee: name, title: "Check totals" }),
					{ kind: "newSession" },
				);
				const id = task.sessions[0]?.conversationId;
				if (!id) throw new Error("missing task session");
				const path = `tasks/${task.id}/sessions/${id}`;
				const card = async () =>
					(await book.statusCards()).find((c) => c.conversationId === id);
				const post = (op: string, text?: string) =>
					rest(app, `${path}/${op}`, {
						method: "POST",
						body: JSON.stringify({
							version: task.version,
							assignmentVersion: task.assignmentVersion,
							text,
						}),
					});
				const barrier = Promise.withResolvers<ReturnType<typeof interrupt>>();
				let first = true;
				onBook((view) => {
					if (!first) return;
					first = false;
					barrier.resolve(interrupt(view, at));
				});
				const before = app.turns.length;
				const request = post(action, action === "send" ? "old" : undefined);
				const early = request.then((response) => {
					throw new Error(`HTTP ${response.status} before ${at}`);
				});
				const gate = await Promise.race([barrier.promise, early]);
				let replacement: TaskRunLease | undefined;
				try {
					await Promise.race([gate.reached, early]);
					const initial = await card();
					expect(initial?.status).toBe("running");
					expect(app.turns).toHaveLength(before);
					const recorded = (await book.history(id))?.messages;
					expect(recorded?.map((m) => m.role)).toEqual([
						action === "send" ? "user" : "handoff",
					]);
					if (race && change === "restore") {
						await team.archive(undefined, name);
						expect(await book.resolveSession(id)).toBeUndefined();
						await team.restore(name);
						expect(await card()).toMatchObject({
							status: "stopped",
							readOnly: false,
						});
					} else if (race) {
						replacement = await book.startRun(id);
						expect(await card()).toEqual(initial);
					}
					expect(await book.get(task.id)).toEqual(task);
					expect(await book.resolveSession(id)).toEqual(task.sessions[0]);
					const live = await card();
					gate.resume();
					const response = await request;
					const dispatched = app.turns.slice(before);
					if (!race) {
						expect(response.status).toBe(200);
						expect(dispatched).toHaveLength(1);
						expect(dispatched[0]?.provenance).toBe(
							action === "start" ? "handoff" : undefined,
						);
						expect(dispatched[0]?.confirmed).not.toBe(true);
						expect((await card())?.status).toBe("idle");
						return;
					}
					expect(response.status).toBe(404);
					expect(await card()).toEqual(live);
					expect((await book.history(id))?.messages).toEqual(recorded);
					if (replacement)
						expect(await replacement.finish(1, "idle")).toBe(true);
					const next = app.turns.length;
					expect((await post("send", "fresh")).status).toBe(200);
					expect(app.turns.slice(next).map((t) => [t.channel, t.text])).toEqual(
						[[`agenttask:${id}`, "fresh"]],
					);
					expect(
						(await book.history(id))?.messages.slice(1).map((m) => m.text),
					).toEqual(["fresh", "visible answer"]);
					expect((await card())?.status).toBe("idle");
					// A refused receipt or rolled-back reply does not undo an invocation.
					expect(
						dispatched.map((t) => [t.text, t.provenance, t.confirmed]),
					).toEqual([]);
				} finally {
					gate.resume();
					await request;
				}
			});
		}
	}
}
