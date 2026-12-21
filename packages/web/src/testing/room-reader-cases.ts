import { expect, test } from "bun:test";
import type { ReaderFixture } from "../host/room-grants.test.ts";

const other = "app:board.room5678";

export function readerCases(
	dynamic: () => ReaderFixture,
	pause: () => PromiseWithResolvers<void>,
	drain: () => Promise<void>,
	role: string,
) {
	test("an in-place role change holds publications until the verifier and room agree", async () => {
		const f = dynamic();
		const a = await f.connect();
		await a.join();
		const wait = pause();
		f.hooks.identity = async () => {
			f.roles.push("app:role:editor");
			await wait.promise;
		};
		const check = a.check();
		await f.post("during");
		await f.card();
		expect([a.granted(), a.frames]).toEqual([false, []]);
		wait.resolve();
		await check;
		await f.post("after");
		expect(a.frames).toEqual(["post:during", "card:1", "post:after"]);
		expect(f.reads.map((v) => v.roles)).toEqual([[role], f.roles]);
	});

	for (const result of ["allow", "deny", "leave", "close", "stop"]) {
		test(`a second join during an in-place verifier edit waits without a spurious refusal: ${result}`, async () => {
			const f = dynamic();
			const a = await f.connect();
			await a.join();
			const wait = pause();
			let calls = 0;
			f.hooks.identity = async () => {
				if (++calls !== 2) return;
				f.roles.push("editor");
				await wait.promise;
				if (result === "deny") f.roles.length = 0;
			};
			const join = a.join(other);
			const focus = a.check();
			await drain();
			expect([a.frames, a.data.subscriptions.has(other)]).toEqual([[], false]);
			expect(f.reads).toHaveLength(1);
			if (result === "leave") await a.leave(other);
			if (result === "close") a.close();
			if (result === "stop") f.host.stop();
			wait.resolve();
			await Promise.all([join, focus]);
			await f.post("new", other);
			await f.card(other);
			expect(calls).toBe(result === "leave" ? 3 : 2);
			expect(a.data.subscriptions.has(other)).toBe(result === "allow");
			if (result === "allow") {
				expect(a.frames).toEqual(["post:new", "card:1"]);
				expect(f.reads.map((v) => v.roles)).toEqual([[role], f.roles, f.roles]);
			} else if (result === "deny") {
				expect(a.frames.toSorted()).toEqual([
					"refused:unknown_room",
					"revoked",
				]);
				expect(f.reads.map((v) => v.roles)).toEqual([[role], [], []]);
			} else expect(a.frames).toEqual([]);
		});
	}

	test("a confirmed display name does not block a join on an unrelated focus check", async () => {
		const f = dynamic();
		const a = await f.connect();
		await a.join();
		f.visitor.principal = { ...f.visitor.principal, displayName: "Ada L" };
		const wait = pause();
		let calls = 0;
		f.hooks.identity = async () => {
			if (++calls === 2) await wait.promise;
		};
		const join = a.join(other);
		const focus = a.check();
		await drain();
		expect([a.data.subscriptions.has(other), a.frames]).toEqual([true, []]);
		wait.resolve();
		await Promise.all([join, focus]);
		expect(calls).toBe(2);
	});

	for (const change of ["name", "roles"]) {
		test(`an overlapping ${change} update cannot wait on a moving login target`, async () => {
			const f = dynamic();
			const a = await f.connect();
			await a.join();
			const replies = Array.from({ length: 6 }, pause);
			let calls = 0;
			f.hooks.identity = async () => {
				const reply = replies[calls++];
				if (change === "roles" && calls === 2) f.roles.push("editor");
				await reply?.promise;
			};
			if (change === "name")
				f.visitor.principal = { ...f.visitor.principal, displayName: "Ada L" };
			const pending = [change === "name" ? a.check() : a.join(other)];
			for (const [i, reply] of replies.entries()) {
				if (i + 1 < replies.length) pending.push(a.check());
				reply.resolve();
				await drain();
				if (i === 0) await f.post("during");
				if (i > 0 || change === "name") {
					expect(a.frames).toEqual(["post:during"]);
					if (change === "roles")
						expect(a.data.subscriptions.has(other)).toBe(true);
				}
			}
			await Promise.all(pending);
			expect(calls).toBe(replies.length);
			expect(f.reads).toHaveLength(change === "name" ? 2 : 3);
		});
	}
}
