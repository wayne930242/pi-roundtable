import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { ApprovalServerFrame } from "../api-types.ts";
import { ADA_DISCORD } from "../testing/app-host.ts";
import { decision, login, runWeb } from "../testing/approval-http.ts";
import { need, single } from "../testing/managed-web.ts";

const changes = (frames: ApprovalServerFrame[]) =>
	frames.filter((f) => f.type === "approvals_changed");
async function until(predicate: () => boolean) {
	const deadline = Date.now() + 5_000;
	while (!predicate() && Date.now() < deadline) await Bun.sleep(10);
	expect(predicate()).toBe(true);
}
describeDb("approval channel", () => {
	test(
		"opt-in watches only, no ref in a signal; gate and close release the subscription",
		() =>
			runWeb(async (h) => {
				const watch = h.api.watch.bind(h.api);
				const listeners = new Set<() => void>();
				h.api.watch = (fn) => {
					listeners.add(fn);
					const off = watch(fn);
					return () => {
						listeners.delete(fn);
						off();
					};
				};
				const watching = await h.open("owner", true);
				expect(listeners.size).toBe(1);
				expect(watching.frames[0]).toMatchObject({
					type: "ready",
					approvals: true,
				});
				expect(h.client.frames[0]).not.toHaveProperty("approvals");
				const other = await h.open("owner2", true);
				expect(listeners.size).toBe(2);
				h.state.speakerOnly = true;
				await h.issue();
				await until(() => changes(watching.frames).length > 0);
				expect(changes(h.client.frames)).toEqual([]);
				const card = need((await h.client.list())?.[0]);
				const before = changes(watching.frames).length;
				await login(h)(`/${card.ref}/decision`, decision(card, "decline"));
				await until(() => changes(watching.frames).length > before);
				for (const change of changes(watching.frames))
					expect(change).toEqual({ type: "approvals_changed" });
				expect(changes(other.frames)).toEqual([]);
				h.gate(ADA_DISCORD);
				await until(() => listeners.size === 1);
				watching.socket.close();
				other.socket.close();
				expect(listeners.size).toBe(0);
			}),
		30000,
	);
	test(
		"the proven live prompt is its only ref; plain and empty-audience prompts stay native",
		() =>
			runWeb(async (h) => {
				const { principal, speakerId, tier } = h.client.socket.data;
				const scope = {
					principalId: principal.id,
					speakerId,
					tier,
					escalate: "none" as const,
				};
				const prompts = need(
					h.surface.prompts(single, scope, {
						source: "Finch",
						requester: "Ada",
						current: () => true,
					}),
				);
				const cancel = new AbortController();
				const calls: string[] = [];
				const proof = prompts.confirm(
					"Live",
					"Only",
					cancel.signal,
					"owner",
					undefined,
					undefined,
					{ approvedPrompt: (id) => calls.push(id) },
				);
				const ordinary = prompts.confirm(
					"Empty",
					"Not projected",
					cancel.signal,
					"owner",
					undefined,
					undefined,
					{ approvers: [] },
				);
				const plain = need(h.surface.prompts(single, scope)).confirm(
					"Plain",
					"Native only",
					cancel.signal,
				);
				const http = login(h);
				try {
					const list = await http();
					const native = [
						...new Map(
							h.client.frames
								.filter((f) => f.type === "prompt")
								.map((f) => [f.prompt.id, f]),
						).values(),
					];
					expect(native).toHaveLength(3);
					const id = need(native[0]).prompt.id;
					expect(list).toMatchObject({
						cards: [
							{
								kind: "live",
								revision: 1,
								ref: id,
								room: single,
								frame: { title: "Live" },
							},
						],
						native: native.map((f, i) => ({
							prompt: f.prompt.id,
							kind: i ? "ordinary" : "live",
							canDecide: true,
						})),
					});
					expect(await login(h, "owner2")()).toMatchObject({
						cards: [],
						native: native.map((f) => ({
							prompt: f.prompt.id,
							canDecide: false,
						})),
					});
					const view = (await http(`/${id}`)) as { generation: string };
					const input = {
						requestId: crypto.randomUUID(),
						generation: view.generation,
						choice: "approve",
					};
					await http(`/${id}/decision`, input, 404);
					await http(`/${id}/decision`, { ...input, revision: 2 }, 404);
					h.state.excluded = true;
					await http(`/${id}`, undefined, 404);
					await http(`/${id}/decision`, { ...input, revision: 1 }, 404);
					h.state.excluded = false;
					const answer = await http(`/${id}/decision`, {
						...input,
						revision: 1,
					});
					expect(answer).toMatchObject({
						revision: 2,
						outcome: "approved",
						ref: id,
					});
					expect(await proof).toBe("approved");
					await h.client.press(id);
					expect(calls).toEqual([id]);
					expect(h.state.models).toBe(0);
				} finally {
					cancel.abort();
					await Promise.all([proof, ordinary, plain]);
				}
			}),
		30000,
	);
});
