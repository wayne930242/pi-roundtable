import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { ADA_DISCORD } from "../testing/app-host.ts";
import {
	type ApprovalHost,
	decision,
	login,
	runWeb,
} from "../testing/approval-http.ts";
import { barrier, group, need, single } from "../testing/managed-web.ts";

function example(title: string, check: (host: ApprovalHost) => Promise<void>) {
	test(title, () => runWeb(check), 30000);
}
async function issue(h: ApprovalHost) {
	await h.issue();
	return need((await h.client.list())?.[0]);
}
describeDb("registered approval HTTP", () => {
	example(
		"a native and an opposite Web press spend only their own seat after grace",
		async (h) => {
			await h.agents.team.createGroup({
				name: "wings",
				displayName: "Wings",
				members: ["finch", "robin"],
			});
			await h.issue(group);
			await Bun.sleep(35);
			const [first, second] = need(await h.client.list());
			const a = need(first),
				b = need(second);
			const http = login(h);
			const counts = [h.state.models, h.state.turns];
			const cards = [a, b].map((c) => ({
				kind: "managed",
				ref: c.ref,
				generation: c.generation,
				prompt: c.prompt,
				target: c.target,
				phase: "open",
				origin: { kind: "web", room: group, seat: c.presenter },
			}));
			expect(await http()).toMatchObject({ cards });
			expect(await http(`/${a.ref}`)).toMatchObject(need(cards[0]));
			expect(new Set([a.prompt, a.ref, a.target, a.generation]).size).toBe(4);
			const request = decision(a);
			await Promise.all([
				http(`/${a.ref}/decision`, request),
				h.client.press(need(a.prompt), false),
			]);
			if (h.effects[0]?.agent)
				await h.context.queue.run(h.effects[0].agent.session, async () => {});
			const receipt = need(await h.client.read(a.ref));
			const choice = need(receipt.decision).choice;
			expect(await http(`/${a.ref}/decision`, request)).toMatchObject({
				decision: { choice },
			});
			expect(await http()).toMatchObject({ cards: [cards[1]] });
			expect(await http(`/${a.ref}`)).toMatchObject({
				decision: { choice },
				origin: { room: group, seat: a.presenter },
			});
			expect(h.effects.length + h.state.declines).toBe(1);
			expect([h.state.models, h.state.turns]).toEqual(counts);
		},
	);
	example(
		"a native winner between the Web read and claim is re-read, never replayed",
		async (h) => {
			const card = await issue(h);
			const read = h.api.read.bind(h.api),
				decide = h.api.decide.bind(h.api);
			let raced = false,
				claims = 0;
			h.api.decide = (...args) => {
				claims++;
				return decide(...args);
			};
			h.api.read = async (...args) => {
				const snapshot = await read(...args);
				if (!raced && snapshot?.phase === "open") {
					raced = true;
					await h.client.press(need(card.prompt), false);
				}
				return snapshot;
			};
			expect(
				await login(h)(`/${card.ref}/decision`, decision(card)),
			).toMatchObject({ phase: "declined", decision: { choice: "decline" } });
			expect(claims).toBe(1);
			expect(h.state.declines).toBe(1);
			expect(h.effects).toHaveLength(0);
		},
	);
	example(
		"only an exact target can stop; a receipt is not the next operation",
		async (h) => {
			const card = await issue(h);
			const http = login(h);
			const stop = {
				generation: card.generation,
				requestId: crypto.randomUUID(),
				target: card.target,
			};
			const path = `/${card.ref}/stop`;
			await http(path, { ...stop, target: card.prompt }, 404);
			await http(path, { ...stop, generation: crypto.randomUUID() }, 404);
			expect(await http(path, stop)).toMatchObject({ phase: "cancelled" });
			const b = await issue(h);
			expect(await http(path, stop)).toMatchObject({ phase: "cancelled" });
			expect(await http()).toMatchObject({ cards: [{ ref: b.ref }] });
			expect(h.effects).toEqual([]);
			expect(h.state.declines).toBe(0);
		},
	);
	example("strict commands, original login and same origin only", async (h) => {
		const card = await issue(h);
		const http = login(h);
		const path = `/${card.ref}/decision`;
		const request = decision(card);
		for (const bad of [
			{ actor: ADA_DISCORD },
			{ ref: card.ref },
			{ choice: "yes" },
			{ requestId: "bad" },
			{ generation: crypto.randomUUID() },
			{ revision: 1 },
			{ target: card.target },
		])
			await http(path, { ...request, ...bad }, 404);
		await http(path, request, 403, { origin: "https://foreign.invalid" });
		await http(path, request, 404, { "content-type": "text/plain" });
		await http(`/${crypto.randomUUID()}`, undefined, 404);
		await http(`/${card.ref}?choice=approve`, undefined, 404);
		await login(h, "owner2", ADA_DISCORD)(path, request, 404);
		await login(h, "unknown")(path, request, 403);
		await http(path, request, 404, { "x-expire-ms": "1" });
		expect(await http()).toMatchObject({ cards: [{ ref: card.ref }] });
		h.state.supersede.abort();
		await http(path, request, 404);
		expect(await http()).toMatchObject({ cards: [] });
		expect(h.effects).toEqual([]);
	});
	example(
		"a readable native prompt is not a managed grant; Stop remains separate",
		async (h) => {
			h.state.speakerOnly = true;
			const card = await issue(h);
			const bob = login(h, "owner2");
			const list = await bob();
			expect(list).toEqual({
				cards: [],
				native: [{ prompt: card.prompt, kind: "managed", canDecide: false }],
			});
			await bob(`/${card.ref}`, undefined, 404);
			for (const choice of ["approve", "decline"])
				await bob(`/${card.ref}/decision`, decision(card, choice), 404);
			const stopped = await bob(`/${card.ref}/stop`, {
				generation: card.generation,
				target: card.target,
				requestId: crypto.randomUUID(),
			});
			expect(stopped).toMatchObject({ phase: "cancelled" });
			expect(stopped).not.toHaveProperty("message");
			expect(h.state.declines).toBe(0);
		},
	);
	example(
		"schedule claim without a native slot, approval is not successful execution",
		async (h) => {
			h.state.effect = async () => {
				throw new Error("fixture delivery failure");
			};
			await h.fire();
			const card = need((await h.client.list())?.[0]);
			const http = login(h);
			const origin = {
				kind: "web",
				room: single,
				seat: "finch",
				scheduled: true,
			};
			expect(await http()).toMatchObject({
				cards: [{ ref: card.ref, origin }],
				native: [],
			});
			const request = decision(card);
			expect(await http(`/${card.ref}/decision`, request)).toMatchObject({
				decision: { choice: "approve" },
			});
			await h.context.queue.run(single, async () => {});
			const receipt = await http(`/${card.ref}`);
			expect(receipt).toMatchObject({
				phase: "failed",
				decision: { choice: "approve" },
				origin,
			});
			expect(receipt).not.toHaveProperty("prompt");
			expect(JSON.stringify(receipt)).not.toContain("fixture delivery failure");
			expect(h.effects).toHaveLength(1);
			expect(h.state.turns).toBe(1);
		},
	);
	example(
		"the read witness is bound to one card object, login and source veto",
		async (h) => {
			const op = await issue(h);
			await h.client.press(need(op.prompt), false);
			const check = await h.client.visit(async (p) => {
				const card = need(await h.api.read(p, op.ref));
				const deliver = () => h.api.delivery?.(p, card);
				expect(deliver()?.turnId).toBeTruthy();
				expect(h.api.delivery?.(p, { ...card })).toBeUndefined();
				await h.client.visit(async (other) => {
					expect(h.api.delivery?.(other, card)).toBeUndefined();
				});
				h.state.excluded = true;
				expect(deliver()).toBeUndefined();
				h.state.excluded = false;
				return deliver;
			});
			expect(need(check)()).toBeUndefined();
		},
	);
	example(
		"a closed Web receipt remains fenced between core read and HTTP delivery",
		async (h) => {
			const card = await issue(h);
			await h.client.press(need(card.prompt), false);
			const http = login(h);
			expect(await http(`/${card.ref}`)).toMatchObject({ phase: "declined" });
			const read = h.api.read.bind(h.api);
			h.api.read = async (...args) => {
				const result = await read(...args);
				h.state.excluded = true;
				return result;
			};
			await http(`/${card.ref}`, undefined, 404);
			expect(h.state.excluded).toBe(true);
		},
	);
	example(
		"a gate change during a registered HTTP read vetoes the whole response",
		async (h) => {
			const card = await issue(h);
			const block = barrier();
			h.state.audience = block.wait;
			const result = login(h)(`/${card.ref}`, undefined, 404);
			try {
				await block.reached;
				h.gate(ADA_DISCORD);
			} finally {
				block.release();
				await result;
			}
			expect(h.effects).toEqual([]);
		},
	);
	example(
		"the dispatch keeps the original login after the HTTP response",
		async (h) => {
			const card = await issue(h);
			const block = barrier();
			const parked = h.context.queue.run(single, block.wait);
			await block.reached;
			try {
				expect(
					await login(h)(`/${card.ref}/decision`, decision(card)),
				).toMatchObject({ phase: "queued" });
				h.gate(ADA_DISCORD);
			} finally {
				block.release();
				await parked;
			}
			await h.context.queue.run(single, async () => {});
			expect(h.effects).toEqual([]);
		},
	);
	test(
		"disabled by default",
		() =>
			runWeb(async (h) => {
				await login(h)("", undefined, 404);
			}, false),
		30000,
	);
});
