import { expect, test } from "bun:test";
import type { PrecheckScriptContext } from "pi-roundtable";
import { grantProvider, runGrant } from "./precheck-grant.ts";
import { precheckBroker } from "./precheck-runner.ts";

function context(
	signal: AbortSignal,
	scope: PrecheckScriptContext["scope"],
): PrecheckScriptContext {
	const firedAt = new Date("2026-06-01T08:00:00Z");
	return {
		signal,
		scope,
		firedAt,
		timeZone: "UTC",
		today: "2026-06-01",
		tier: "member",
		tools: [{ server: "desk", tool: "summary" }],
		schedule: {
			id: 1,
			title: "summary",
			channel: "desk:work",
			target: "owner",
			prompt: "read",
			recurrence: { kind: "once", date: "2026-06-01", time: "08:00" },
			nextRun: firedAt,
			createdById: "ada",
			createdByName: "Ada",
			createdTier: "member",
			createdAt: firedAt,
		},
	};
}

for (const change of ["provider", "missing", "abort"]) {
	test(`the trusted grant is checked on each call: ${change}`, async () => {
		const stop = new AbortController();
		let refused = false;
		const server = {
			name: "desk",
			tools: ["summary"],
			url: "https://desk.example.test",
			approvalGeneration: "v1",
		};
		const live = async () => [server];
		const provider = grantProvider(
			{
				image: "synthetic",
				grant: live,
				runRoot: "/tmp",
				uid: 1000,
				gid: 1000,
			},
			16,
		);
		const seen: (string | undefined)[] = [];
		const ctx = context(stop.signal, {
			deny: () => {
				refused = true;
			},
			allow: async (_s, _t, _args, id) => {
				seen.push(id);
				return true;
			},
		});
		const granted = await runGrant(ctx, live, provider);
		if (!granted) throw new Error("missing fixture grant");
		let calls = 0;
		const broker = precheckBroker({
			...granted,
			signal: ctx.signal,
			maxCalls: 4,
			fetchImpl: async () => {
				calls++;
				return Response.json({ result: {} });
			},
		});
		const request = () =>
			broker(
				new Request("https://broker/mcp/desk", {
					method: "POST",
					body: JSON.stringify({
						method: "tools/call",
						params: { name: "summary" },
					}),
				}),
			);
		try {
			expect((await request()).status).toBe(200);
			expect(seen).toEqual([provider(server, "summary")]);
			if (change === "missing") server.tools = [];
			if (change === "provider") server.approvalGeneration = "v2";
			if (change === "abort") stop.abort();
			expect((await request()).status).toBe(change === "abort" ? 410 : 403);
			expect([calls, refused]).toEqual([1, change !== "abort"]);
		} finally {
			granted.finish();
		}
	});
}

test("the broker checks the actual input before forwarding and stops on the first refusal", async () => {
	let calls = 0;
	let checks = 0;
	let denied = false;
	const broker = precheckBroker({
		servers: [
			{ name: "desk", tools: ["summary"], url: "https://desk.example.test" },
		],
		signal: new AbortController().signal,
		maxCalls: 4,
		scope: {
			allow: async (server, tool, input) => {
				checks++;
				return (
					server === "desk" && tool === "summary" && input.period === "weekly"
				);
			},
			deny: () => {
				denied = true;
			},
		},
		fetchImpl: async () => {
			calls++;
			return Response.json({ result: {} });
		},
	});
	const tryCall = (period: string) =>
		broker(
			new Request("https://broker/mcp/desk", {
				method: "POST",
				body: JSON.stringify({
					method: "tools/call",
					params: { name: "summary", arguments: { period } },
				}),
			}),
		);
	expect((await tryCall("weekly")).status).toBe(200);
	expect((await tryCall("monthly")).status).toBe(403);
	expect((await tryCall("weekly")).status).toBe(403);
	expect([checks, calls, denied]).toEqual([2, 1, true]);
});
