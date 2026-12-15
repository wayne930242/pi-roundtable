import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type {
	HistoryBarrier,
	HistoryHost,
} from "../../agents/task-run-history.test.ts";
import type { TurnRequest } from "../../domain/ports.ts";
import { isTaskHelperChannel } from "../../domain/task-channel.ts";
import type { RunnerHostOptions } from "./runner-host.ts";

interface Fixture {
	h: HistoryHost;
	session: Awaited<ReturnType<HistoryHost["start"]>>;
	restart(): Promise<HistoryHost>;
	barrier(): HistoryBarrier;
	withPi(steps: RunnerHostOptions["steps"]): Promise<{
		turns: TurnRequest[];
		stops: [string, boolean][];
		aborted: string[];
	}>;
}

export function restartHelperCase(current: () => Fixture) {
	test("a Stop addressed to the lost request after restart spares the new turn and its helper", async () => {
		const {
			h,
			session: { id, handle },
			restart,
			barrier,
			withPi,
		} = current();
		const { startRun } = h.book;
		h.book.startRun = async (key) => {
			await startRun(key);
			throw new Error("lost after publication");
		};
		const old = crypto.randomUUID();
		await expect(handle.run("old", undefined, undefined, old)).rejects.toThrow(
			"lost after publication",
		);
		await h.lose(id);
		const next = await restart();
		const chat = await next.open(id);
		expect(chat.channel).toBe(handle.channel);
		expect((await next.book.statusCards())[0]?.status).toBe("stopped");
		const helper = barrier();
		const { turns, stops, aborted } = await withPi([
			fauxAssistantMessage(
				[
					fauxToolCall("helper_create", {
						display_name: "Reader",
						prompt: "Check the sum.",
						task: "Read the totals.",
					}),
				],
				{ stopReason: "toolUse" },
			),
			async () => {
				await helper.pause();
				return fauxAssistantMessage("checked");
			},
			fauxAssistantMessage("answer"),
		]);
		const fresh = chat.run("fresh", undefined, undefined, crypto.randomUUID());
		try {
			await helper.reached(fresh);
			expect(turns).toHaveLength(2);
			const child = turns[1];
			expect(child && isTaskHelperChannel(child.channel)).toBe(true);
			expect(await chat.stopRequest?.(old)).toBe(false);
			helper.resume();
			expect((await fresh).ok).toBe(true);
			expect({ stops, aborted }).toEqual({ stops: [], aborted: [] });
			expect(
				(await next.book.history(id))?.messages.map((m) => m.text),
			).toEqual(["old", "fresh", "answer"]);
		} finally {
			helper.resume();
			await Promise.allSettled([fresh]);
		}
	}, 20_000);
}
