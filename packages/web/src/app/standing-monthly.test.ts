import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { StandingRequestView, StandingView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

describeDb("monthly standing schedules", () => {
	test("only a precise last weekday can be confirmed; read and retry preserve a paused slot", async () => {
		const app = await bootHandoff({ campaigns: true });
		try {
			const task = await app.book.create({
				title: "month end",
				assignee: "scout",
			});
			const base = `tasks/${task.id}/standing`;
			const http = (path: string, body?: unknown) =>
				rest(app, base + path, {
					headers: {
						"x-task-principal": encodeURIComponent(app.principal("owner")),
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
			const submit = `/requests/${id}/confirm`;
			const monthly = {
				kind: "monthly-last-weekday",
				weekday: "fri",
				time: "16:00",
			} as const;
			const input = {
				version: 1,
				taskVersion: task.version,
				source: null,
				document: "Check numbers.",
				assignee: "scout",
				schedules: [monthly],
			};
			for (const fields of [
				{ weekday: undefined },
				{ weekday: "friday" },
				{ weekday: ["fri"] },
				{ weekdays: ["fri"] },
				{ time: "24:00" },
				{ time: "16:60" },
				{ time: " 16:00" },
				{ ordinal: 4 },
				{ timeZone: "UTC" },
				{ kind: "monthly" },
			]) {
				const res = await http(submit, {
					...input,
					schedules: [{ ...monthly, ...fields }],
				});
				expect(res.status).toBe(400);
				await res.text();
			}
			const receipt = await read<StandingRequestView>(submit, input);
			expect(receipt.status).toBe("confirmed");
			const saved = await read<StandingView>("");
			expect(saved.settings.schedules).toEqual([monthly]);
			expect(saved.nextRun).toBeString();
			expect(saved.schedules).toEqual([
				{
					slot: 0,
					paused: false,
					nextRun: saved.nextRun,
					timeZone: saved.settings.timeZone,
					recurrence: monthly,
				},
			]);
			await read("/schedules/0/pause", {
				id,
				taskVersion: (await app.book.get(task.id))?.version,
			});
			expect(await read(submit, input)).toEqual(receipt);
			expect(await read("")).toMatchObject({
				nextRun: null,
				schedules: [{ paused: true, nextRun: null, recurrence: monthly }],
			});
		} finally {
			await app.stop();
		}
	}, 30000);
});
