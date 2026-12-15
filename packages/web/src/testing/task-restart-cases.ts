import { expect, test } from "bun:test";
import type { ChannelKey } from "pi-roundtable";
import type {
	TaskHistoryView,
	TaskStatusView,
	TaskStopView,
	TasksView,
	TaskTurnView,
} from "../api-types.ts";
import { until } from "./app-fixture.ts";
import { rest } from "./e-host.ts";
import { post, route, withOrigin } from "./task-run-origin.ts";
import type { boot } from "./task-runs-host.ts";

async function read<T>(app: { socket: string }, path: string, body?: unknown) {
	const response = await rest(app, path, {
		...(body !== undefined && post(body)),
		signal: AbortSignal.timeout(5000),
	});
	expect(response.status).toBe(200);
	return (await response.json()) as T;
}

async function load(app: { socket: string }, path: string) {
	const book = await read<TasksView>(app, "tasks?previews=1");
	const status = await read<TaskStatusView>(app, "tasks/status");
	const history = await read<TaskHistoryView>(app, `${path}/history`);
	const [card] = status.cards;
	const [task] = book.tasks;
	if (!card || !task) throw new Error("Missing task or status card");
	expect(status.cards).toHaveLength(1);
	expect(task.status).toBe("open");
	expect(task.sessions).toHaveLength(1);
	expect(task.sessions[0]).toMatchObject(history.session);
	expect(card).toMatchObject({
		taskId: task.id,
		conversationId: history.session.conversationId,
		assignmentVersion: task.assignmentVersion,
		readOnly: false,
	});
	// The browser fixture is compiled under web's JSX/DOM project, not the server's.
	const { renderTask } = await import(
		new URL("../../web/task-restart-view.tsx", import.meta.url).href
	);
	const html: string = renderTask(book, status, history);
	expect(html).toContain('class="task-message"');
	return {
		history,
		card,
		version: task.version,
		controls: {
			stop: html.includes('class="task-stop"'),
			canType:
				html.includes('class="task-composer"') &&
				/<textarea\b(?![^>]*\b(?:disabled|readonly)\b)[^>]*>/i.test(html),
		},
	};
}

export function taskRestartCases() {
	for (const stage of [
		"stop",
		"published",
		"registered",
		"returned",
	] as const) {
		test(
			stage === "stop"
				? "a second host missing Stop leaves the live turn alone; its own host can stop it without replay on restart"
				: `${stage}: after confirmed process loss the owner can type on the original link without replay`,
			() =>
				withOrigin(
					async (origin, finish, reopen, suspended) => {
						const path = route(origin);
						const { assignmentVersion, channel, requestId } = origin;
						const initial = await load(origin, path);
						expect(initial.card.status).toBe("running");
						expect(initial.controls).toEqual({ stop: true, canType: false });
						expect(initial.history.messages).toHaveLength(1);
						expect(initial.history.messages[0]).toMatchObject({
							role: "user",
							text: "hold-open",
							files: [],
						});
						expect(initial.card.requestId).toBe(requestId);
						const observer = await reopen();
						try {
							expect(await load(observer, path)).toEqual(initial);
							const result = await read<TaskStopView>(
								observer,
								`${path}/stop`,
								{ assignmentVersion, requestId },
							);
							expect(result).toEqual({ stopped: false });
							expect(await load(observer, path)).toEqual(initial);
							expect(observer.turns).toEqual([]);
							expect(observer.stops).toEqual([]);
							if (stage === "registered") {
								await suspended(async () => {
									expect(await load(observer, path)).toEqual(initial);
								});
								await finish("crash");
								const recovered = await load(observer, path);
								expectPaused(recovered, initial, "Already running observer");
								expect(await load(observer, path)).toEqual(recovered);
							}
						} finally {
							await observer.stop();
						}
						if (stage !== "registered")
							await finish(stage === "stop" ? "stop" : "crash");
						const restarted = await reopen();
						try {
							const after = await load(restarted, path);
							expectPaused(after, initial, stage);
							await continueOnLink(restarted, path, after, channel, requestId);
						} finally {
							await restarted.stop();
						}
					},
					stage === "stop" ? "registered" : stage,
				),
			40_000,
		);
	}
}

type Page = Awaited<ReturnType<typeof load>>;
function expectPaused(after: Page, initial: Page, reason: string) {
	expect(after.history).toEqual(initial.history);
	expect({ status: after.card.status, ...after.controls }, reason).toEqual({
		status: "stopped",
		stop: false,
		canType: true,
	});
	expect(after.card.requestId).toBeUndefined();
	expect(after.card).toMatchObject({
		placement: initial.card.placement,
		placedAt: initial.card.placedAt,
		revision: initial.card.revision + 1,
	});
}

async function continueOnLink(
	app: Awaited<ReturnType<typeof boot>>,
	path: string,
	{ history, version }: Page,
	channel: ChannelKey,
	previousId: string,
) {
	expect(app.turns).toEqual([]);
	const { session } = history;
	const { assignmentVersion } = session;
	const input = { assignmentVersion, version, text: "Continue here hold-open" };
	const duplicate = await rest(
		app,
		`${path}/send`,
		post({ ...input, requestId: previousId }),
	);
	expect(duplicate.status).toBe(409);
	const requestId = crypto.randomUUID();
	const fresh = read<TaskTurnView>(app, `${path}/send`, {
		...input,
		requestId,
	});
	try {
		const finish = await until(async () => app.pending.get(channel));
		expect((await load(app, path)).card.requestId).toBe(requestId);
		const stale = await read<TaskStopView>(app, `${path}/stop`, {
			assignmentVersion,
			requestId: previousId,
		});
		expect(stale).toEqual({ stopped: false });
		expect(app.stops).toEqual([]);
		expect(app.pending.get(channel)).toBe(finish);
	} finally {
		app.pending.get(channel)?.({ ok: true, text: "visible answer" });
		app.pending.delete(channel);
		await fresh;
	}
	expect(await fresh).toEqual({ session, version, status: "answered" });
	expect(app.turns.map((r) => r.channel)).toEqual([channel]);
	const page = await read<TaskHistoryView>(app, `${path}/history`);
	expect(page.messages).toHaveLength(3);
	expect(page.messages[0]).toEqual(history.messages[0]);
	expect(page.messages[1]).toMatchObject({
		role: "user",
		text: input.text,
	});
	expect(page.messages[2]).toMatchObject({
		role: "assistant",
		text: "visible answer",
	});
}
