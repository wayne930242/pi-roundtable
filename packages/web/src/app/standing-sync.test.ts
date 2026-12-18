import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { StandingRequestView, StandingView } from "../api-types.ts";
import { Client, ofType, rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

describeDb("standing confirmation and schedule synchronization", () => {
	test("both owner tabs refresh after pause and removal; the original assignment survives an empty schedule and reassignment", async () => {
		const app = await bootHandoff({ campaigns: true });
		const clients: Client[] = [];
		try {
			const task = await app.book.create({ title: "reports", assignee: "old" });
			const base = `tasks/${task.id}/standing`;
			const http = (path: string, body?: unknown, who = "owner") =>
				rest(app, base + path, {
					who,
					headers: {
						"x-task-principal": encodeURIComponent(app.principal(who)),
					},
					...(body !== undefined && {
						method: "POST",
						body: JSON.stringify(body),
					}),
				});
			async function read<T>(path: string, body?: unknown): Promise<T> {
				const res = await http(path, body);
				expect(res.status).toBe(200);
				return JSON.parse(await res.text());
			}
			const { id } = await read<StandingRequestView>("/requests", {
				requestId: crypto.randomUUID(),
			});
			await read(`/requests/${id}/confirm`, {
				version: 1,
				taskVersion: task.version,
				source: null,
				document: "Private report",
				assignee: "scout",
				schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
			});
			const confirmed = await app.book.get(task.id);
			if (!confirmed) throw new Error("missing task");
			const denied = await http("", undefined, "other");
			expect(denied.ok).toBe(false);
			expect(await denied.text()).not.toMatch(
				/assignmentVersion|Private report/,
			);
			for (const who of ["owner", "owner", "other"]) {
				const tab = await Client.open(app, who);
				if (!tab) throw new Error("missing socket");
				clients.push(tab);
				await tab.take(ofType("ready"));
			}
			const changed = ofType("task_status_changed");
			for (const action of ["pause", "remove"]) {
				await read(`/schedules/0/${action}`, {
					id,
					taskVersion: confirmed.version,
				});
				for (const tab of clients.slice(0, 2)) {
					expect(await tab.take(changed, 1000)).toEqual({
						type: "task_status_changed",
					});
				}
				expect(clients[2]?.frames.filter(changed)).toEqual([]);
				expect((await app.book.get(task.id))?.version).toBe(confirmed.version);
				expect(await read<StandingView>("")).toMatchObject({
					schedules: action === "pause" ? [{ paused: true }] : [],
				});
			}
			const away = await app.book.change(confirmed, {
				kind: "assign",
				agent: "old",
			});
			const back = await app.book.change(away, {
				kind: "assign",
				agent: "scout",
			});
			expect(back.assignmentVersion).not.toBe(confirmed.assignmentVersion);
			expect((await read<StandingView>("")).settings).toMatchObject({
				assignmentVersion: confirmed.assignmentVersion,
			});
		} finally {
			for (const client of clients) client.close();
			await app.stop();
		}
	});
});
