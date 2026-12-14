import { expect, test } from "bun:test";
import type { AgentInbox, InboxMessage, InboxReceipt } from "pi-roundtable";
import * as sandbox from "./index.ts";
import { post } from "./testing/pi-broker-fixture.ts";

const input = { summary: " missing\n  tool  ", details: "  not found  " };
const author = { name: "Guest" };
const accepted: InboxReceipt = {
	status: "accepted",
	room: "app:ops",
	agent: { name: "ops", displayName: "Ops" },
	outcome: Promise.resolve({ status: "ran" }),
};
function setup(deliver: AgentInbox["deliver"] = async () => accepted) {
	expect(typeof sandbox.SandboxReports).toBe("function");
	let now = 0;
	const reports = new sandbox.SandboxReports({
		inbox: { deliver },
		target: "ops",
		now: () => now,
		from: ({ channel, profile, author }) =>
			`${profile} in ${channel} for ${author.name}`,
		visible: ({ summary, details }) => `${summary}: ${details}`,
		guidance: "Ask first.",
		sent: "Sent.",
		duplicate: "Already sent.",
		limit: "Limit reached.",
	});
	return {
		reports,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

test("the Pi broker uses the admitted author and host target across rebuilt brokers and profiles", async () => {
	const sent: [string, InboxMessage][] = [];
	const { reports, advance } = setup(async (name, message) => {
		sent.push([name, message]);
		return accepted;
	});
	async function call(profile: string) {
		const broker = new sandbox.PiSandboxBroker({
			model: "model",
			oauthToken: () => "unused",
			tools: {
				names: ["report_environment"],
				call: async (_name, input, { channel, profile, speaker }) =>
					reports.report(channel, profile, speaker, input),
			},
		});
		const release = broker.bind({
			channel: "chat:1",
			profile,
			speaker: { ...author, id: "g" },
			signal: new AbortController().signal,
			thinking: "low",
		});
		try {
			const response = await broker.handle(
				post("/tools/report_environment", {
					input: { ...input, target: "other", author: "Other" },
				}),
			);
			return await response.json();
		} finally {
			release();
		}
	}
	expect(await call("reader")).toMatchObject({ ok: true, text: "Sent." });
	advance(599999);
	expect(await call("writer")).toMatchObject({
		ok: true,
		text: "Already sent.",
	});
	expect(sent).toEqual([
		[
			"ops",
			{
				kind: "report",
				from: "reader in chat:1 for Guest",
				text: "Summary: missing tool\n\nnot found",
				visible: "missing tool: not found",
				guidance: "Ask first.",
			},
		],
	]);
	advance(1);
	expect(await call("writer")).toMatchObject({ ok: true, text: "Sent." });
});

test("a rolling day counts reservations per channel across profiles and frees them exactly at expiry", async () => {
	const { reports, advance } = setup();
	const report = (n: number) =>
		reports.report("chat:1", String(n), author, {
			...input,
			details: String(n),
		});
	for (let i = 0; i < 20; i++) {
		expect(await report(i)).toEqual({ ok: true, text: "Sent." });
		advance(1);
	}
	expect(await reports.report("chat:2", "other", author, input)).toEqual({
		ok: true,
		text: "Sent.",
	});
	advance(86400000 - 21);
	expect(await report(20)).toEqual({ ok: false, error: "Limit reached." });
	advance(1);
	expect(await report(20)).toEqual({ ok: true, text: "Sent." });
	expect(await report(21)).toEqual({ ok: false, error: "Limit reached." });
});

test("overlap cannot report success before the first delivery, or consume quota on failed or refused posts", async () => {
	const pending = Promise.withResolvers<InboxReceipt>();
	let calls = 0;
	const { reports } = setup(async () => {
		if (++calls === 1) return pending.promise;
		if (calls === 2)
			return {
				status: "refused",
				reason: "archived",
				message: "choose an active agent",
			};
		return accepted;
	});
	const call = (details = "not found") =>
		reports.report("chat:1", "new", author, {
			summary: "missing tool",
			details,
		});
	const first = reports.report("chat:1", "old", author, input);
	const second = call();
	expect(calls).toBe(1);
	pending.reject(new Error("offline"));
	expect(await first).toMatchObject({
		ok: false,
		error: expect.stringContaining("offline"),
	});
	expect(await second).toMatchObject({ ok: false });
	expect(await call()).toEqual({ ok: false, error: "choose an active agent" });
	for (let n = 0; n < 20; n++)
		expect((await call(n === 0 ? undefined : String(n))).ok).toBe(true);
	expect(calls).toBe(22);
});

test("empty or non-string fields are refused before a delivery", async () => {
	let calls = 0;
	const { reports } = setup(async () => {
		calls++;
		return accepted;
	});
	for (const body of [
		{},
		{ summary: "", details: "X" },
		{ summary: "Y", details: "  " },
		{ summary: 12, details: "X" },
	]) {
		expect((await reports.report("chat:1", "one", author, body)).ok).toBe(
			false,
		);
	}
	expect(calls).toBe(0);
});
