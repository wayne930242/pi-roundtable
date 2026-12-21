import { expect, test } from "bun:test";
import type { ReaderFixture } from "../host/room-grants.test.ts";

export function firstReaderCases(
	dynamic: () => ReaderFixture,
	pause: () => PromiseWithResolvers<void>,
	drain: () => Promise<void>,
	role: string,
) {
	// Subscribe has its login answer but not yet a viewer. Only its gate is
	// slow; later visibility frames can start and finish their own checks.
	async function start(initial = false) {
		const f = dynamic();
		if (!initial) f.roles.length = 0;
		const a = await f.connect();
		const reached = pause();
		const gate = pause();
		const replies: string[][] = [];
		let calls = 0;
		const edit = { run: async () => {} };
		f.hooks.identity = async () => {
			calls++;
			const roles = f.visitor.roles;
			await edit.run();
			replies.push([...roles]);
		};
		f.state.gate = async () => {
			f.state.gate = async () => {};
			reached.resolve();
			await gate.promise;
		};
		const join = a.join();
		await reached.promise;
		expect(a.data.roomReader).toBeUndefined();
		async function check(change: () => void, finish = () => {}) {
			const editing = pause();
			const answer = pause();
			edit.run = async () => {
				edit.run = async () => {};
				change();
				editing.resolve();
				await answer.promise;
				finish();
			};
			const pending = a.check();
			await editing.promise;
			return async () => {
				answer.resolve();
				await pending;
				await drain();
			};
		}
		return { f, a, gate, join, check, replies, calls: () => calls };
	}

	for (const trial of ["no-edit", "unchanged-reader", "retract", "confirm"]) {
		test(`first admission while a later role edit is pending: ${trial}`, async () => {
			const initial = trial === "unchanged-reader";
			const edited = trial === "retract" || trial === "confirm";
			const { f, a, gate, join, check, replies, calls } = await start(initial);
			const answer = await check(
				() => {
					if (edited) f.roles.push(role);
				},
				() => {
					if (trial === "retract") f.roles.length = 0;
				},
			);
			gate.resolve();
			await drain();
			await f.post("before");
			await f.card();
			expect(replies).toEqual([initial ? [role] : []]);
			const before = initial ? ["post:before", "card:1"] : [];
			const refused = ["refused:unknown_room"];
			expect(a.frames).toEqual(trial === "no-edit" ? refused : before);
			expect(a.granted()).toBe(initial);
			expect(a.data.subscriptions.size).toBe(Number(initial));
			expect(f.reads.map((v) => v.roles)).toEqual(edited ? [] : replies);
			await answer();
			await join;
			await f.post("after");
			await f.card();
			const allowed = initial || trial === "confirm";
			expect(calls()).toBe(2);
			expect(replies).toEqual([initial ? [role] : [], allowed ? [role] : []]);
			expect(f.reads.map((v) => v.roles)).toEqual([allowed ? [role] : []]);
			expect(a.granted()).toBe(allowed);
			expect(a.frames).toEqual(
				allowed ? [...before, "post:after", "card:1"] : refused,
			);
		});
	}

	test("first admission waits for a restored role and its room grant before starting the card queue", async () => {
		const { f, a, gate, join, check, calls } = await start(true);
		const answer = await check(
			() => f.roles.pop(),
			() => f.roles.push(role),
		);
		const grant = pause();
		f.state.read = async () => {
			await grant.promise;
			return true;
		};
		gate.resolve();
		await drain();
		expect([f.reads, a.frames]).toEqual([[], []]);
		await answer();
		expect(f.reads.map((v) => v.roles)).toEqual([[role]]);
		await f.card();
		await f.post("pending");
		expect([a.granted(), a.frames]).toEqual([false, []]);
		grant.resolve();
		await join;
		const buttons = pause();
		f.state.buttons = () => buttons.promise;
		await f.card();
		await f.post("following");
		expect(a.frames).toEqual([]);
		buttons.resolve();
		await drain();
		expect(calls()).toBe(2);
		expect(a.frames).toEqual(["card:1", "post:following"]);
	});

	for (const outcome of [
		"deny",
		"error",
		"refuse",
		"relink",
		"leave",
		"close",
		"stop",
	]) {
		test(`first admission cannot outlive a failed check or cancellation: ${outcome}`, async () => {
			const { f, a, gate, join, check, calls } = await start();
			const answer = await check(() => f.roles.push(role));
			gate.resolve();
			await drain();
			expect([a.granted(), a.frames, f.reads]).toEqual([false, [], []]);
			if (outcome === "deny") f.state.read = async () => false;
			if (outcome === "error")
				f.state.read = async () => {
					throw new Error("room unavailable");
				};
			if (outcome === "refuse") f.hooks.refused = true;
			if (outcome === "relink") f.visitor.principal.id = "other";
			if (outcome === "leave") await a.leave();
			if (outcome === "close") a.close();
			if (outcome === "stop") f.host.stop();
			await answer();
			await join;
			await f.card();
			await f.post("late");
			const denied = outcome === "deny" || outcome === "error";
			expect(calls()).toBe(outcome === "leave" ? 3 : 2);
			expect(a.closed()).toBe(["refuse", "relink", "close"].includes(outcome));
			expect(a.data.subscriptions.size).toBe(0);
			expect(a.granted()).toBe(false);
			expect(f.reads.map((v) => v.roles)).toEqual(denied ? [[role]] : []);
			expect(a.frames).toEqual(denied ? ["refused:unknown_room"] : []);
		});
	}

	for (const allow of [true, false]) {
		test(`first admission uses the newer login even if the edit finishes last: ${allow}`, async () => {
			const { f, a, gate, join, check, calls } = await start();
			const old = await check(() => f.roles.push(role));
			gate.resolve();
			await drain();
			expect(f.reads).toEqual([]);
			f.visitor.roles = allow ? [role, "editor"] : [];
			await a.check();
			await drain();
			expect(a.granted()).toBe(allow);
			await f.post("current");
			await old();
			await join;
			await f.card();
			expect(calls()).toBe(3);
			expect(f.reads.map((v) => v.roles)).toEqual([f.visitor.roles]);
			expect(a.frames).toEqual(
				allow ? ["post:current", "card:1"] : ["refused:unknown_room"],
			);
		});
	}

	for (const order of ["newer", "older", "stale-answer", "second-room"]) {
		test(`first admission sees an edit after its own login despite overlapping checks: ${order}`, async () => {
			const f = dynamic();
			const newer = order === "newer";
			const joined = order === "second-room";
			const room = joined ? "app:board.room5678" : "app:board.room1234";
			if (!joined && !newer) f.roles.length = 0;
			const a = await f.connect();
			if (joined) await a.join();
			// With a newer editor, the edit restores the roles from connect,
			// not the ones the verifier returned for this subscribe.
			if (newer) f.roles.length = 0;
			const reached = pause();
			const gate = pause();
			const edit = pause();
			const edited = pause();
			const answer = pause();
			const replies: string[][] = [];
			let calls = 0;
			f.hooks.identity = async () => {
				if (++calls === (newer ? 2 : 1)) {
					await edit.promise;
					f.roles.push(joined ? "extra" : role);
					edited.resolve();
					await answer.promise;
					if (order !== "stale-answer") f.roles.pop();
				}
				replies.push([...f.roles]);
			};
			f.state.gate = async () => {
				f.state.gate = async () => {};
				reached.resolve();
				await gate.promise;
			};
			const requests = newer
				? [a.join(room), a.check()]
				: [a.check(), a.join(room)];
			await reached.promise;
			const current = joined ? [role] : [];
			expect(replies).toEqual([current]);
			expect(!!a.data.roomReader).toBe(joined);
			edit.resolve();
			await edited.promise;
			gate.resolve();
			await drain();
			await f.post("before", room);
			await f.card(room);
			if (joined) {
				await f.card();
				await f.post("held");
			}
			expect(replies).toEqual([current]);
			expect({
				reads: f.reads.map((v) => v.roles),
				frames: a.frames,
				granted: f.host.access.readNow(a.data, room),
				joined: a.data.subscriptions.has(room),
			}).toEqual({
				reads: joined ? [[role]] : [],
				frames: [],
				granted: false,
				joined: false,
			});
			answer.resolve();
			await Promise.all(requests);
			await f.post("after", room);
			expect(calls).toBe(2);
			expect(replies).toEqual([
				current,
				order === "stale-answer" ? [role] : current,
			]);
			expect(f.reads.map((v) => v.roles)).toEqual(
				joined ? [[role], [role], [role]] : [[]],
			);
			expect(a.data.subscriptions.has(room)).toBe(joined);
			expect(a.frames).toEqual(
				joined
					? ["card:1", "post:held", "post:after"]
					: ["refused:unknown_room"],
			);
		});
	}

	test("first admission follows a second edit but not an endless stream of identical checks", async () => {
		const { f, a, gate, join, check, calls } = await start();
		const first = await check(() => f.roles.push(role));
		gate.resolve();
		await drain();
		expect(f.reads).toEqual([]);
		let release = await check(() => f.roles.push("editor"));
		await first();
		expect(f.reads).toEqual([]);
		for (let i = 0; i < 5; i++) {
			const next = await check(() => {});
			await release();
			expect(a.granted()).toBe(true);
			expect(a.data.subscriptions.size).toBe(1);
			release = next;
		}
		await f.card();
		await f.post("tail");
		await release();
		await join;
		expect(calls()).toBe(8);
		expect(f.reads.map((v) => v.roles)).toEqual([[role, "editor"]]);
		expect(a.frames).toEqual(["card:1", "post:tail"]);
	});
}
