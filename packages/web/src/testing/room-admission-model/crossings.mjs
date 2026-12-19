import { equal, deepStrictEqual as same } from "node:assert/strict";
import { drain, run } from "./route.mjs";

const fresh = ["prompt:open", "activity"];
const delivered = [...fresh, "post:new"];
const joined = [true, ...delivered];
const left = [false];

// First operation waits at login or the gate. Inspect the raw Set even after
// close: a late grant must not add membership to a disconnected socket.
export async function crossings(check, historical) {
	for (const stage of ["login", "gate", "read"]) {
		for (const outcome of ["leave", "close", "rejoin"]) {
			if (historical && stage === "read") continue;
			await run(
				async ({ a, ask, pause, post, notices, reads, observeWaiters }) => {
					const shared = stage === "read" && outcome === "rejoin";
					const waiters = shared ? observeWaiters() : undefined;
					ask();
					const release = pause(stage);
					const old = a.send("subscribe");
					await drain();
					release.reached();
					if (outcome === "close") a.close();
					else await a.send("unsubscribe");
					const again = outcome === "rejoin" ? a.send("subscribe") : undefined;
					await drain();
					same(a.frames, again && stage !== "read" ? fresh : []);
					if (shared) {
						same(waiters, ["start:1", "start:2"]);
						equal(reads.length, 1, "Both joins await the same kind read");
					}
					await release();
					await Promise.all([old, again]);
					if (shared) {
						same(waiters, ["start:1", "start:2", "settled:1", "settled:2"]);
						equal(reads.length, 1, "No second kind read after settlement");
					}
					await post();
					same(notices, []);
					check(
						`${stage}:join-${outcome}`,
						[a.member(), ...a.frames],
						again ? joined : left,
						outcome === "close"
							? [true]
							: again
								? [true, ...fresh, ...delivered]
								: joined,
					);
				},
			);
		}
	}
	for (const stage of ["login", "gate"]) {
		for (const mode of ["joined", "render", "read-empty", "read-member"]) {
			await run(async ({ a, ask, pause, render, refresh, post, notices }) => {
				if (mode !== "read-empty") {
					await a.send("subscribe");
					same(a.frames.splice(0), ["activity"]);
				}
				ask();
				same(a.frames.splice(0), mode === "read-empty" ? [] : ["prompt:open"]);
				const paint = mode === "render" ? await render() : undefined;
				const release = pause(stage);
				const old = a.send("unsubscribe");
				await drain();
				release.reached();
				const allow =
					mode === "read-member"
						? await refresh()
						: mode === "read-empty"
							? pause("read")
							: undefined;
				const again = a.send("subscribe");
				await drain();
				allow?.reached();
				if (paint) await paint();
				if (allow) same(a.frames, []);
				await release();
				await old;
				if (allow) await allow();
				await again;
				await post();
				same(notices, []);
				check(
					`${stage}:leave-${mode}`,
					[a.member(), ...a.frames],
					joined,
					allow ? left : [false, ...fresh, ...(paint ? ["card:old"] : [])],
				);
			});
		}
	}
}

export async function controls(check) {
	for (const mode of ["leave", "rejoin", "close"]) {
		await run(async ({ a, ask, post }) => {
			ask();
			await a.send("subscribe");
			same(a.frames.splice(0), fresh);
			if (mode === "close") a.close();
			else await a.send("unsubscribe");
			if (mode === "rejoin") await a.send("subscribe");
			await post();
			check(`serial:${mode}`, a.frames, mode === "rejoin" ? delivered : []);
		});
	}
	// A login refusal requests transport close, unlike a gated frame. Model
	// the actual close callback separately; make no handshake-time promise.
	for (const op of ["subscribe", "unsubscribe"]) {
		await run(async ({ a, ask, pause, post }) => {
			if (op === "unsubscribe") await a.send("subscribe");
			a.frames.length = 0;
			const login = pause("login");
			const first = a.send(op);
			await drain();
			await login(false);
			await first;
			equal(a.closes.length, 1);
			equal(a.closes[0][1], "forbidden");
			a.close();
			ask();
			await post();
			check(`login-refused:${op}`, a.frames, ["refused:forbidden"]);
		});
	}
	// Gate answers update socket state on completion, even when membership
	// tickets are obsolete. This is an observation, not a proposed gate policy.
	await run(async ({ a, ask, pause, post }) => {
		ask();
		a.gate(true);
		const answer = pause("gate");
		const old = a.send("unsubscribe");
		await drain();
		answer.reached();
		a.gate(false);
		await a.send("subscribe");
		await answer();
		await old;
		equal(a.c.gated, true);
		equal(a.member(), true);
		await post("gated");
		await a.send("visibility");
		equal(a.c.gated, false);
		await post();
		check("late-gate", a.frames, [
			...fresh,
			"gate:1",
			"refused:gated",
			"gate:0",
			"prompt:open",
			"post:new",
		]);
	});
}
