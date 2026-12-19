import { expect, test } from "bun:test";
import {
	type PrecheckMcpServer,
	precheckScriptRunner,
} from "./precheck-runner.ts";

test("save evidence resolves a granted provider without running the script or reading a credential", async () => {
	const scope = {
		channel: "desk:sample",
		target: "owner",
		tier: "member",
	} as const;
	const server: PrecheckMcpServer = {
		name: "desk",
		url: "https://first.example.test/mcp",
		tools: ["send"],
		token() {
			throw new Error("not needed");
		},
	};
	const runner = precheckScriptRunner({
		image: "synthetic",
		uid: 1000,
		gid: 1000,
		runRoot: "/tmp",
		grant: (s) => {
			expect(s).toEqual(scope);
			return [server];
		},
	});
	const resolve = async () => runner.approvalProvider?.(scope, "desk", "send");
	expect(await resolve()).toBeUndefined();
	server.approvalGeneration = "generation-one";
	const first = await resolve();
	expect(first).toBeDefined();
	expect(await resolve()).toBe(first);
	expect(first).not.toContain("generation-one");
	expect(first).not.toContain("example.test");
	server.url = "https://second.example.test/mcp";
	const moved = await resolve();
	expect(moved).not.toBe(first);
	server.approvalGeneration = "generation-two";
	expect(await resolve()).not.toBe(moved);
	server.tools = ["read"];
	expect(await resolve()).toBeUndefined();
});
