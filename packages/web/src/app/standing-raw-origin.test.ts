import { afterAll, beforeAll, expect, test } from "bun:test";
import type { TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { ConfigView } from "../api-types.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { actions, bootHandoff } from "../testing/work-handoff-host.ts";

type Host = Awaited<ReturnType<typeof bootHandoff>>;
async function outing(host: Host, task?: TaskSummary) {
	const next = await host.book.change(
		task ??
			(await host.book.create({ title: "Audit tables", assignee: "scout" })),
		{ kind: "newSession" },
	);
	const id = next.sessions.at(-1)?.conversationId;
	if (!id || !host.team.taskConversation) throw new Error("Missing link");
	const chat = await host.team.taskConversation(host.speaker, host.book, id);
	expect((await chat.run("Check this table")).ok).toBe(true);
	const todo = await host.book.createTodo?.({
		conversationId: id,
		title: "Check subtotal",
		assignee: "scout",
	});
	if (!todo) throw new Error("Missing todo");
	return { task: next, id, todo, chat };
}

async function request(host: Host, cid: string, fromBoard: boolean) {
	const input = {
		config: (await (await rest(host, "config")).json()) as ConfigView,
		origin: ORIGIN,
		owner: host.owner,
		socket: host.socket,
		cid,
		fromBoard,
	};
	// The DOM and Bun host use separate TypeScript projects.
	const {
		requestStanding,
	}: { requestStanding(view: typeof input): Promise<void> } = await import(
		new URL("../../web/standing-raw-origin-view.tsx", import.meta.url).href
	);
	await requestStanding(input);
}

describeDb("standing requests from exact conversation links", () => {
	let host: Host;
	beforeAll(async () => {
		host = await bootHandoff({ campaigns: true });
	}, 30000);
	afterAll(async () => host?.stop());
	for (const fromBoard of [true, false])
		test(`${fromBoard ? "work index" : "older card"}: unfinished work blocks rt.finish until an explicit transfer`, async () => {
			const first = await outing(host);
			const sibling = fromBoard ? undefined : await outing(host, first.task);
			const task = sibling?.task ?? first.task;
			await request(host, first.id, fromBoard);
			const [pending] =
				(
					await host.book.listStandingRequestsPage?.({
						taskId: task.id,
						limit: 2,
					})
				)?.requests ?? [];
			if (!pending) throw new Error("No pending request");
			let answer: string | undefined;
			host.controls.during = async (turn) => {
				const rt = (await actions(host.host, turn, "tool:")).get("rt");
				const result = await rt?.execute("finish", {
					action: "finish",
					result: "Done",
					evidence: "Table",
					unfinished: [],
				});
				answer = result?.content[0]?.text;
			};
			try {
				expect((await first.chat.run("Try to finish")).ok).toBe(true);
			} finally {
				delete host.controls.during;
			}
			expect({
				origin: pending.conversationId,
				closed: !!(await host.book.closing?.(task.id, first.id)),
			}).toEqual({ origin: first.id, closed: false });
			expect(answer).toContain("current status does not allow");
			const path = `tasks/${task.id}`;
			const headers = { "x-task-principal": encodeURIComponent(host.owner) };
			const confirm = await rest(
				host,
				`${path}/standing/requests/${pending.id}/confirm`,
				{
					headers,
					method: "POST",
					body: JSON.stringify({
						version: pending.version,
						taskVersion: task.version,
						source: first.id,
						assignee: "scout",
						document: "Check each issue",
						schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
					}),
				},
			);
			expect(confirm.status).toBe(200);
			expect(
				await (await rest(host, `${path}/todos`, { headers })).json(),
			).toMatchObject({ todos: [{ id: first.todo.id }], more: false });
			if (sibling)
				expect(
					(
						await host.book.listTodosPage?.({
							conversationId: sibling.id,
							history: true,
							limit: 5,
						})
					)?.todos,
				).toEqual([sibling.todo]);
		}, 30000);
});
