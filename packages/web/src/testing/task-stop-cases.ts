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
				expect(await (await fresh).json()).toMatchObject({ status: "stopped" });
			} finally {
				app.pending.get(channel)?.({ ok: true, text: "cleanup" });
				app.pending.delete(channel);
				await Promise.allSettled([old, fresh]);
			}
		});
	}
}
