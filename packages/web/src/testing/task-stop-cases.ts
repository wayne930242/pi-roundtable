import { expect, test } from "bun:test";
import { until } from "./app-fixture.ts";
import { rest } from "./e-host.ts";
import type { boot } from "./task-runs-host.ts";

type App = Awaited<ReturnType<typeof boot>>;
const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});

export async function stopInput(
	app: App,
	id: string,
	assignmentVersion: number,
) {
	const response = await rest(app, "tasks/status");
	expect(response.status).toBe(200);
	const { cards } = (await response.json()) as {
		cards: { conversationId: string; requestId?: string }[];
	};
	const card = cards.find((c) => c.conversationId === id);
	expect(card).toBeDefined();
	expect(card).not.toHaveProperty("lease");
	return { assignmentVersion, requestId: card?.requestId };
}

export function taskStopCases(current: () => App) {
	for (const action of ["start", "send", "resume"] as const) {
		test(`${action}: Stop while queued cancels only the identified request and spends its id`, async () => {
			const app = current();
			const task = await app.book.change(
				await app.book.create({ assignee: "scout", title: "Review" }),
				{ kind: "newSession" },
			);
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing session");
			const path = `tasks/${task.id}/sessions/${id}`;
			const channel = `agenttask:${id}` as const;
			const requestId = crypto.randomUUID();
			const { assignmentVersion, version } =
				action === "resume"
					? await app.book.change(task, { kind: "complete" })
					: task;
			const gate = Promise.withResolvers<void>();
			const blocker = app.queue.run(channel, () => gate.promise);
			const before = app.turns.length;
			const request = rest(
				app,
				`${path}/${action}`,
				post({
					assignmentVersion,
					version,
					requestId,
					...(action !== "start" && { text: "first" }),
				}),
			);
			try {
				await until(async () => app.queue.size(channel) === 2 || undefined);
				for (const [target, stopped] of [
					[crypto.randomUUID(), false],
					[requestId, true],
					[requestId, false],
				] as const) {
					const response = await rest(
						app,
						`${path}/stop`,
						post({ assignmentVersion, requestId: target }),
					);
					expect(await response.json()).toEqual({ stopped });
				}
				gate.resolve();
				const receipt = await (await request).json();
				const history = (await app.book.history(id))?.messages;
				expect(history).toEqual([]);
				expect(receipt).toMatchObject({ status: "stopped" });
				if (action === "start") expect(receipt).not.toHaveProperty("unsaved");
				else expect(receipt).toHaveProperty("unsaved", true);
				const input = {
					assignmentVersion,
					version: (await app.book.get(task.id))?.version,
					text: "duplicate",
					requestId,
				};
				expect((await rest(app, `${path}/send`, post(input))).status).toBe(409);
				expect((await app.book.history(id))?.messages).toEqual(history);
				expect(app.turns).toHaveLength(before);
				expect(
					(
						await rest(
							app,
							`${path}/send`,
							post({ ...input, requestId: crypto.randomUUID(), text: "fresh" }),
						)
					).status,
				).toBe(200);
				expect(app.turns.slice(before).map((t) => t.text)).toEqual(["fresh"]);
			} finally {
				gate.resolve();
				await Promise.allSettled([blocker, request]);
			}
		});
	}

	for (const reason of ["missing", "delayed", "duplicate"]) {
		test(`a ${reason} Stop cannot interrupt the next HTTP turn on the same assignment`, async () => {
			const app = current();
			const task = await app.book.change(
				await app.book.create({ assignee: "scout" }),
				{ kind: "newSession" },
			);
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing session");
			const path = `tasks/${task.id}/sessions/${id}`;
			const channel = `agenttask:${id}`;
			const { assignmentVersion, version } = task;
			const run = (text: string) =>
				rest(app, `${path}/send`, post({ assignmentVersion, version, text }));
			const old = run("old hold-open");
			let fresh: Promise<Response> | undefined;
			try {
				const finish = await until(async () => app.pending.get(channel));
				const stop = post(await stopInput(app, id, assignmentVersion));
				if (reason === "duplicate")
					expect(await (await rest(app, `${path}/stop`, stop)).json()).toEqual({
						stopped: true,
					});
				else {
					app.pending.delete(channel);
					finish({ ok: true, text: "old answer" });
				}
				expect((await old).status).toBe(200);
				fresh = run("new hold-open");
				await until(async () => app.pending.get(channel));
				const signals = app.stops.length;
				const wrong = await rest(
					app,
					`${path}/stop`,
					reason === "missing" ? post({ assignmentVersion }) : stop,
				);
				expect({
					reply: await wrong.json(),
					signals: app.stops.slice(signals),
					running: app.pending.has(channel),
				}).toEqual({ reply: { stopped: false }, signals: [], running: true });
				const right = await stopInput(app, id, assignmentVersion);
				expect(right.requestId).toBeString();
				expect(
					await (await rest(app, `${path}/stop`, post(right))).json(),
				).toEqual({ stopped: true });
				const receipt = await (await fresh).json();
				expect(receipt).toMatchObject({ status: "stopped" });
				expect(receipt).not.toHaveProperty("unsaved");
				expect(
					(await app.book.history(id))?.messages.map((m) => m.text),
				).toContain("new hold-open");
			} finally {
				app.pending.get(channel)?.({ ok: true, text: "cleanup" });
				app.pending.delete(channel);
				await Promise.allSettled([old, fresh]);
			}
		});
	}
}
