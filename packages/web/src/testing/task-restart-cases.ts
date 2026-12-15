import { expect, test } from "bun:test";
import type { ChannelKey } from "pi-roundtable";
import type {
	TaskHistoryView,
	TaskStatusView,
	TaskStopView,
	TasksView,
	TaskTurnView,
} from "../api-types.ts";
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
	for (const crash of [false, true]) {
		test(
			crash
				? "after confirmed process loss the owner can type on the original link without replay"
				: "a second host missing Stop leaves the live turn alone; its own host can stop it without replay on restart",
			() =>
				withOrigin(async (origin, finish, reopen) => {
					const path = route(origin);
					const { assignmentVersion, channel } = origin;
					const initial = await load(origin, path);
					expect(initial.card.status).toBe("running");
					expect(initial.controls).toEqual({ stop: true, canType: false });
					expect(initial.history.messages).toHaveLength(1);
					expect(initial.history.messages[0]).toMatchObject({
						role: "user",
						text: "hold-open",
						files: [],
					});
					// Only this harness knows the exact origin exited without settling.
					// The ledger has no durable runner detector. An empty local runtime
					// and a missed Stop are identical in the live control.
					if (crash) await finish("crash");
					const observer = await reopen();
					try {
						const before = await load(observer, path);
						expect(before.history).toEqual(initial.history);
						const result = await read<TaskStopView>(observer, `${path}/stop`, {
							assignmentVersion,
						});
						expect(result).toEqual({ stopped: false });
						const refreshed = await load(observer, path);
						expect(refreshed.history).toEqual(initial.history);
						expect(observer.turns).toEqual([]);
						if (crash) {
							expectPaused(
								refreshed,
								initial,
								`Restart: ${before.card.status}; Stop: ${result.stopped}; history: one request, no reply or replay`,
							);
							await continueOnLink(observer, path, refreshed, channel);
						} else {
							expect(before).toEqual(initial);
							expect(refreshed).toEqual(initial);
						}
					} finally {
						await observer.stop();
					}
					if (crash) return;
					await finish("stop");
					const restarted = await reopen();
					try {
						const after = await load(restarted, path);
						expectPaused(after, initial, "Normal stop");
						await continueOnLink(restarted, path, after, channel);
					} finally {
						await restarted.stop();
					}
				}),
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
) {
	expect(app.turns).toEqual([]);
	const { session } = history;
	const response = await read<TaskTurnView>(app, `${path}/send`, {
		assignmentVersion: session.assignmentVersion,
		version,
		text: "Continue here",
	});
	expect(response).toEqual({ session, version, status: "answered" });
	expect(app.turns.map((r) => r.channel)).toEqual([channel]);
	const page = await read<TaskHistoryView>(app, `${path}/history`);
	expect(page.messages).toHaveLength(3);
	expect(page.messages[0]).toEqual(history.messages[0]);
	expect(page.messages[1]).toMatchObject({
		role: "user",
		text: "Continue here",
	});
	expect(page.messages[2]).toMatchObject({
		role: "assistant",
		text: "visible answer",
	});
}
