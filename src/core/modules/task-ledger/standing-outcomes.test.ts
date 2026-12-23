import { expect, test } from "bun:test";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { standingSchedules } from "../schedules/standing.ts";

const once = { kind: "once", date: "2099-05-01", time: "12:00" } as const;

describeDb("one-off standing attendance", () => {
	test("number actual admissions across the task; never credit a manual start on a stopped link", async () => {
		const h = await draftHost(crypto.randomUUID(), { campaigns: true });
		try {
			const { book } = h;
			const task = await book.change(
				await book.create({ title: "Monthly tables", assignee: "scout" }),
				{ kind: "newSession" },
			);
			const source = task.sessions[0]?.conversationId;
			if (!source) throw new Error("missing source");
			expect((await (await h.open(source)).run("first")).ok).toBe(true);
			const taskId = task.id;
			const request = await book.requestStanding?.({
				taskId,
				requestId: crypto.randomUUID(),
			});
			if (!request) throw new Error("missing request");
			await book.confirmStanding?.({
				id: request.id,
				version: request.version,
				taskId,
				taskVersion: task.version,
				source,
				document: "Check tables",
				assignee: "scout",
				schedules: [once, once, once],
			});
			const timings = await standingSchedules(h.ledger)?.(
				new Date("2099-05-03"),
			);
			const [skip, stop, start] = timings ?? [];
			if (!skip || !stop || !start) throw new Error("missing timings");
			await skip.claim(undefined);
			const open = h.server.team.taskConversation;
			if (!open) throw new Error("missing open");
			open.withSubmission = (speaker, manager, request, send) => {
				const publish = manager.startRun;
				if (!publish) throw new Error("missing publication");
				manager.startRun = async (id) => {
					const handle = await publish(id);
					expect(
						await (await h.open(id)).stopRequest?.(request.requestId),
					).toBe(true);
					return handle;
				};
				return h.submit(speaker, manager, request, send);
			};
			await (await stop.claim(undefined))?.(() => false);
			open.withSubmission = h.submit;
			const stopped = (await book.get(taskId))?.sessions[1]?.conversationId;
			if (!stopped) throw new Error("missing prepared link");
			expect(await book.campaign?.(stopped)).toBeUndefined();
			await (await start.claim(undefined))?.(() => false);
			expect((await (await h.open(stopped)).run("manual")).ok).toBe(true);
			// The due run says what started it; the owner's own two do not.
			expect(h.runtime.turns.map((turn) => turn.handle?.cause)).toEqual([
				undefined,
				{ kind: "schedule", name: "Monthly tables" },
				undefined,
			]);
			const page = await book.listCampaignsPage?.({ taskId, limit: 10 });
			expect(page?.total).toBe(3);
			expect(
				page?.campaigns.find((c) => c.conversationId === stopped)?.number,
			).toBe(3);
			const slots = await book.standingSchedules?.(taskId);
			expect(slots?.map((s) => s.nextRun)).toEqual([null, null, null]);
			expect(slots?.map((s) => s.campaignNumber)).toEqual([
				undefined,
				undefined,
				2,
			]);
		} finally {
			await h.stop();
		}
	}, 20000);
});
