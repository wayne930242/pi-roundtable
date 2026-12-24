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
	interface Started {
		test: string;
		rounds: { guarded: string; control: string }[];
	}
	const start = async () => {
		const started = (await (await ask("", "POST")).json()) as Started;
		const [round] = started.rounds;
		if (!round) throw new Error("no round");
		return { ...started, ...round };
	};
	const finish = async (test: string) =>
		(await ask(`/${test}`, "DELETE")).json();
	const none = { guarded: false, control: false };
	const came = { guarded: false, control: true };
	const told = async (response: Response) => {
		const headers = Object.fromEntries(response.headers);
		delete headers.date;
		return { status: response.status, headers, text: await response.text() };
	};

	test("tells who arrived, to the person who asked", async () => {
		const { test: id, guarded, control } = await start();
		const held = await framed(`/${id}/${guarded}`);
		expect(held.headers.get("connection-allowlist")).toBe("()");
		expect(held.headers.get("referrer-policy")).toBe("no-referrer");
		expect(held.headers.get("content-security-policy")).toContain(
			"default-src 'none'",
		);
		expect(await held.text()).toContain('+"/arrived"');
		const free = await framed(`/${id}/${control}`);
		expect(free.headers.has("connection-allowlist")).toBe(false);
		await framed(`/${id}/${control}/arrived`);
		expect(await finish(id)).toEqual({ rounds: [came, none, none] });

		// Every other answer is the one for a place that is not there.
		const nowhere = await host.request("/nothing-like-it");
		const missing = [nowhere.status, await nowhere.text()];
		const other = await start();
		for (const [path, method, who] of [
			["", "GET", "owner"],
			[`/${id}`, "DELETE", "owner"],
			[`/${id}/${guarded}`, "GET", "owner"],
			[`/${other.test}`, "GET", "owner"],
			[`/${other.test}`, "DELETE", "other"],
			[`/${other.test}/${other.guarded}`, "GET", "other"],
			[`/${other.test}/${other.guarded}`, "GET", "member"],
			[`/${other.test}/${other.guarded}`, "GET", ""],
			[`/${other.test}/guarded`, "GET", "owner"],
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
		expect(await finish(other.test)).toEqual({ rounds: [none, none, none] });
	});

	test("counts an arrival without a login, and answers it like a place that is not there", async () => {
		const nowhere = await told(await host.request("/nothing-like-it"));
		const one = await start();
		for (const number of [one.control, one.guarded])
			await framed(`/${one.test}/${number}`);
		// Only a read of the very address counts, and only a number that was given out.
		const beside = `/${one.test}/${one.guarded}/arrived`;
		for (const [path, method] of [
			[beside, "POST"],
			[beside, "HEAD"],
			[`${beside}/`, "GET"],
			[`${beside}/x`, "GET"],
			[`/${one.test}/${one.guarded}`, "GET"],
			[`/${one.test}/${one.test}/arrived`, "GET"],
			[`/${one.test}/${crypto.randomUUID()}/arrived`, "GET"],
		] as const)
			expect((await ask(path, method, "")).status).toBe(404);
		// The login is refused now, as it is when it ran out or cannot be checked.
		host.state.refused = true;
		try {
			for (const who of ["", "owner", "owner"]) {
				const path = `/frame-test/${one.test}/${one.control}/arrived`;
				const dest = { "sec-fetch-dest": "iframe" };
				expect(
					await told(await host.request(path, "GET", undefined, who, dest)),
				).toEqual(nowhere);
			}
		} finally {
			host.state.refused = false;
		}
		expect(await finish(one.test)).toEqual({ rounds: [came, none, none] });
	});

	test("has few open at once", async () => {
		const open: string[] = [];
		for (let n = 0; n < TRIAL_LIMITS.each; n += 1)
			open.push((await start()).test);
		expect((await ask("", "POST")).status).toBe(404);
		for (const id of open) await finish(id);
		await finish((await start()).test);
	});
});
