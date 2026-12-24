import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { type SpaceHost, spaceHost } from "../../testing/space-host.ts";
import { TRIAL_LIMITS } from "./trial-server.ts";

describeDb("the test of frames over a real host", () => {
	let host: SpaceHost;
	beforeAll(async () => {
		host = await spaceHost();
	}, 30_000);
	afterAll(async () => host?.stop());
	const ask = (path: string, method = "GET", who = "owner") =>
		host.request(`/frame-test${path}`, method, undefined, who);
	/** As a browser asks for the document of a frame. */
	const framed = (path: string) =>
		host.request(`/frame-test${path}`, "GET", undefined, "owner", {
			"sec-fetch-dest": "iframe",
		});
	const start = async () => {
		const { test } = (await (await ask("", "POST")).json()) as { test: string };
		return test;
	};
	const finish = async (test: string) =>
		(await ask(`/${test}`, "DELETE")).json();

	test("tells who arrived, to the person who asked", async () => {
		const id = await start();
		const guarded = await framed(`/${id}/guarded`);
		expect(guarded.headers.get("connection-allowlist")).toBe("()");
		expect(guarded.headers.get("content-security-policy")).toContain(
			"default-src 'none'",
		);
		expect(await guarded.text()).toContain('+"/arrived"');
		const control = await framed(`/${id}/control`);
		expect(control.headers.has("connection-allowlist")).toBe(false);
		const arrived = await framed(`/${id}/control/arrived`);
		expect(await finish(id)).toEqual({ guarded: false, control: true });

		// Every other answer is the one for a place that is not there.
		const nowhere = await host.request("/nothing-like-it");
		const missing = [nowhere.status, await nowhere.text()];
		expect([arrived.status, await arrived.text()]).toEqual(missing);
		const other = await start();
		for (const [path, method, who] of [
			["", "GET", "owner"],
			[`/${id}`, "DELETE", "owner"],
			[`/${id}/guarded`, "GET", "owner"],
			[`/${id}/guarded/arrived`, "GET", "owner"],
			[`/${other}`, "GET", "owner"],
			[`/${other}`, "DELETE", "other"],
			[`/${other}/guarded`, "GET", "other"],
			[`/${other}/guarded`, "GET", "member"],
			[`/${other}/guarded`, "GET", ""],
			[`/${other}/guarded/arrived`, "GET", ""],
			[`/${other}/else`, "GET", "owner"],
			[`/${other}/guarded/arrived/x`, "GET", "owner"],
			["", "POST", "member"],
			["", "POST", ""],
		] as const) {
			const response = await ask(path, method, who);
			expect([
				path,
				method,
				who,
				response.status,
				await response.text(),
			]).toEqual([path, method, who, ...missing]);
		}
		expect(await finish(other)).toEqual({ guarded: false, control: false });
	});

	test("has few open at once", async () => {
		const open: string[] = [];
		for (let n = 0; n < TRIAL_LIMITS.each; n += 1) open.push(await start());
		expect((await ask("", "POST")).status).toBe(404);
		for (const id of open) await finish(id);
		await finish(await start());
	});
});
