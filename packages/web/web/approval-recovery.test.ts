import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import {
	APP_PROTOCOL_VERSION,
	type ApprovalDetail,
	type ApprovalSnapshot,
	type ManagedApprovalView,
} from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { waitingIndex } from "./lib/approval-index.ts";

const client = store.approvals;
const ready = (principal = "viewer") =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		approvals: true,
		principal,
		name: "Viewer",
		uploads: { perMessage: 0, maxBytes: 0 },
	});
const operation = (): ManagedApprovalView => ({
	kind: "managed",
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	target: crypto.randomUUID(),
	presenter: "Source",
	requester: "Requester",
	message: "Publish a notice",
	phase: "open",
	at: new Date().toISOString(),
	expiresAt: new Date(Date.now() + 600000).toISOString(),
	origin: { kind: "personal", scheduled: true, turnId: crypto.randomUUID() },
});
const list = (...cards: ManagedApprovalView[]) =>
	Response.json({ cards, native: [] } satisfies ApprovalSnapshot);
const denied = () => Response.json({ error: "unavailable" }, { status: 404 });
const index = () => store.getState().approvals;
const lookup = (ref: string) => index()?.byRef.get(ref);
function shown(ref: string): ApprovalDetail {
	const card = lookup(ref);
	if (!card) throw new Error("Expected an authorized card");
	return card;
}
const ids = () => waitingIndex(store.getState()).map((row) => row.id);
const changed = () => store.dispatch({ type: "approvals_changed" });
// Flush the fetch, body and store continuations without advancing the clock.
async function tick(ms = 0) {
	jest.advanceTimersByTime(ms);
	for (let i = 0; i < 50; i++) await Promise.resolve();
}
const limit = 10000;
const root = "api/approvals";
const gets: { path: string; signal: AbortSignal }[] = [];
const posts: { path: string; body: unknown; signal: AbortSignal }[] = [];
let serve: (path: string) => Response | Promise<Response>;
let post: () => Response | Promise<Response>;
let restore: () => void;
const reads = (ref: string) => gets.filter((g) => g.path === `${root}/${ref}`);

beforeEach(() => {
	jest.useFakeTimers();
	gets.length = posts.length = 0;
	post = denied;
	const spy = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init,
	) => {
		const signal = init?.signal;
		if (!signal) throw new Error("Missing cancellation signal");
		const path = String(url);
		if (init?.method === "POST") {
			posts.push({ path, signal, body: JSON.parse(String(init.body)) });
			return post();
		}
		gets.push({ path, signal });
		return serve(path);
	}) as typeof fetch);
	restore = () => spy.mockRestore();
});
afterEach(() => {
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: crypto.randomUUID(),
		name: "Next",
		uploads: { perMessage: 0, maxBytes: 0 },
	});
	restore();
	jest.useRealTimers();
});

for (const phase of ["headers", "body"]) {
	test(`a list stuck at ${phase} locks stale actions and backs off before recovering without reconnect`, async () => {
		const a = operation(),
			b = operation(),
			old = operation();
		const held = Promise.withResolvers<Response>();
		const body = Promise.withResolvers<ApprovalSnapshot>();
		const response = list();
		const json = spyOn(response, "json").mockReturnValue(body.promise);
		serve = () => list(a);
		ready();
		await tick();
		const stale = shown(a.ref);
		serve = () => (phase === "headers" ? held.promise : response);
		changed();
		await tick();
		for (let i = 0; i < 20; i++) changed();
		client.refresh();
		await tick(limit - 1);
		expect(gets).toHaveLength(2);
		expect(json).toHaveBeenCalledTimes(phase === "body" ? 1 : 0);
		expect(lookup(a.ref)).toBe(stale);
		expect(index()?.status).toBe("ready");
		serve = () => list(a, b);
		await tick(1);
		expect(index()?.status).toBe("unavailable");
		expect(gets[1]?.signal.aborted).toBe(true);
		await client.decide(stale, "decline");
		await client.stop(stale);
		expect(posts).toHaveLength(0);
		await tick(999);
		expect(gets).toHaveLength(2);
		await tick(1);
		expect(index()?.status).toBe("ready");
		expect(ids()).toEqual([a.ref, b.ref].sort());
		const fresh = index();
		held.resolve(list(old));
		body.resolve({ cards: [old], native: [] });
		await tick();
		expect(index()).toBe(fresh);
		changed();
		await tick();
		expect(gets.map((g) => g.path)).toEqual(Array(4).fill(root));
		expect(jest.getTimerCount()).toBe(1); // Only card expiry.
	});
}

test("one hung detail body cannot stall a new card, lose a sibling denial or retire a ref after recovery", async () => {
	const a = operation(),
		b = operation(),
		next = operation();
	serve = () => list(a, b);
	ready();
	await tick();
	const old = shown(a.ref);
	const body = Promise.withResolvers<ApprovalDetail>();
	const held = list();
	const json = spyOn(held, "json").mockReturnValue(body.promise);
	serve = (path) =>
		path === root ? list(next) : path.endsWith(a.ref) ? held : denied();
	changed();
	await tick();
	expect(json).toHaveBeenCalledTimes(1);
	await tick(limit);
	expect(reads(a.ref)[0]?.signal.aborted).toBe(true);
	expect(ids()).toEqual([next.ref]);
	expect(lookup(b.ref)).toBeUndefined();
	await client.decide(old, "approve");
	await client.stop(old);
	expect(posts).toHaveLength(0);
	serve = (path) =>
		path === root ? list(next) : Response.json({ ...a, phase: "queued" });
	await tick(1000);
	expect(lookup(a.ref)).toMatchObject({ phase: "queued" });
	const before = index();
	body.resolve({ ...a, phase: "expired" });
	await tick();
	expect(index()).toBe(before);
	changed();
	await tick();
	expect(lookup(a.ref)).toMatchObject({ phase: "queued" });
	expect(reads(a.ref)).toHaveLength(3);
	expect(reads(b.ref)).toHaveLength(1);
	expect(jest.getTimerCount()).toBe(1);
});

test("repeated hanging detail GETs share a deadline, back off and all abort on gate loss", async () => {
	const cards = Array.from({ length: 32 }, operation);
	serve = () => list(...cards);
	ready();
	await tick();
	const held = Promise.withResolvers<Response>();
	serve = (path) => (path === root ? list() : held.promise);
	changed();
	await tick();
	const active = () => gets.filter((g) => g.path !== root && !g.signal.aborted);
	expect(active().length).toBeGreaterThan(0);
	expect(active().length).toBeLessThanOrEqual(8);
	expect(jest.getTimerCount()).toBe(2); // One deadline, one expiry.
	for (const delay of [1000, 2000, 4000]) {
		await tick(limit);
		expect(active()).toHaveLength(0);
		expect(jest.getTimerCount()).toBe(1);
		const count = gets.length;
		await tick(delay - 1);
		expect(gets).toHaveLength(count);
		await tick(1);
		expect(active().length).toBeGreaterThan(0);
		expect(active().length).toBeLessThanOrEqual(8);
	}
	expect(
		new Set(gets.filter((g) => g.path !== root).map((g) => g.path)).size,
	).toBe(cards.length);
	store.dispatch({
		type: "gate",
		steps: [
			{ id: "step", label: "Step", required: true, open: { page: "profile" } },
		],
	});
	expect(active()).toHaveLength(0);
	expect(index()?.byRef.size).toBe(0);
	expect(jest.getTimerCount()).toBe(0);
	serve = () => list();
	ready("new-viewer");
	await tick();
	const clean = index(),
		count = gets.length;
	held.resolve(Response.json({ ...cards[0], phase: "queued" }));
	await tick(limit * 4);
	expect(index()).toBe(clean);
	expect(gets).toHaveLength(count);
	expect(jest.getTimerCount()).toBe(0);
});

for (const action of ["decision", "stop"]) {
	test(`a lost ${action} and repeated 404 stay locked even with a watch and a stale list; a new watch can recover a receipt`, async () => {
		const a = operation();
		serve = (path) => (path === root ? list(a) : denied());
		ready();
		const close = client.watch(a.ref);
		await tick();
		const stale = shown(a.ref);
		post = () => Promise.reject(new Error("lost acknowledgement"));
		if (action === "decision") await client.decide(stale, "approve");
		else await client.stop(stale);
		await tick();
		expect(lookup(a.ref)).toBeUndefined();
		expect(reads(a.ref)).toHaveLength(1);
		for (let i = 0; i < 12; i++) {
			changed();
			await tick(30000);
			expect(ids()).toEqual([]);
			expect(lookup(a.ref)).toBeUndefined();
		}
		expect(reads(a.ref)).toHaveLength(1);
		expect(jest.getTimerCount()).toBe(0);
		await client.decide(stale, "decline");
		await client.stop(stale);
		expect(posts).toHaveLength(1);
		expect(posts[0]).toMatchObject({
			path: `${root}/${a.ref}/${action}`,
			body: {
				generation: a.generation,
				...(action === "stop" && { target: a.target }),
			},
		});
		close?.();
		const receipt: ApprovalDetail = {
			...a,
			phase: "cancelled",
			stoppedAt: a.at,
		};
		serve = (path) => (path === root ? list(a) : Response.json(receipt));
		const unwatch = client.watch(a.ref);
		await tick();
		expect(lookup(a.ref)).toEqual(receipt);
		expect(ids()).toEqual([]);
		serve = (path) => (path === root ? list(a) : denied());
		changed();
		await tick();
		expect(lookup(a.ref)).toBeUndefined();
		changed();
		await tick();
		expect(reads(a.ref)).toHaveLength(3);
		expect(lookup(a.ref)).toBeUndefined();
		expect(posts).toHaveLength(1);
		unwatch?.();
	});
}

for (const mode of ["decision", "watch"]) {
	test(`a truncated 200 is not a denial: retry the ${mode} detail without another POST or reconnect`, async () => {
		const a = operation();
		const verify = mode === "decision";
		const snapshot = () => (verify ? list(a) : list());
		serve = (path) =>
			path === root ? snapshot() : new Response("{", { status: 200 });
		ready();
		await tick();
		const unwatch = verify ? undefined : client.watch(a.ref);
		if (verify) {
			post = () => Promise.reject(new Error("lost acknowledgement"));
			await client.decide(shown(a.ref), "approve");
		}
		await tick();
		expect(reads(a.ref)).toHaveLength(1);
		expect(lookup(a.ref)).toBeUndefined();
		expect(index()?.pending.has(`stop:${a.ref}`)).toBe(verify);
		const current: ApprovalDetail = verify ? a : { ...a, phase: "queued" };
		serve = (path) => (path === root ? snapshot() : Response.json(current));
		await tick(999);
		expect(reads(a.ref)).toHaveLength(1);
		await tick(1);
		expect(lookup(a.ref)).toEqual(current);
		expect(reads(a.ref)).toHaveLength(2);
		expect(index()?.pending.size).toBe(0);
		expect(posts).toHaveLength(verify ? 1 : 0);
		unwatch?.();
	});
}

test("a failing detail at maximum backoff does not defer a queued list refresh", async () => {
	const a = operation(),
		b = operation();
	const busy = () => new Response(null, { status: 503 });
	serve = (path) => (path === root ? list() : busy());
	ready();
	const unwatch = client.watch(a.ref);
	await tick();
	for (const delay of [1000, 2000, 4000, 8000]) await tick(delay);
	const held = Promise.withResolvers<Response>();
	serve = (path) => (path === root ? list() : held.promise);
	await tick(16000);
	for (let n = 0; n < 10; n++) changed();
	await tick();
	expect(reads(a.ref)).toHaveLength(6);
	serve = (path) => (path === root ? list(b) : busy());
	held.resolve(busy());
	await tick();
	expect(ids()).toEqual([b.ref]);
	expect(reads(a.ref)).toHaveLength(7);
	await tick(29999);
	expect(reads(a.ref)).toHaveLength(7);
	await tick(1);
	expect(reads(a.ref)).toHaveLength(8);
	expect(posts).toHaveLength(0);
	unwatch?.();
});

test("a missing unacknowledged operation gets one fresh verification on reappearance, never a list-only grant", async () => {
	const a = operation();
	serve = () => list(a);
	ready();
	await tick();
	const original = shown(a.ref);
	serve = (path) => (path === root ? list() : denied());
	await client.decide(original, "decline");
	await tick();
	for (let i = 0; i < 6; i++) {
		changed();
		await tick();
	}
	expect(reads(a.ref)).toHaveLength(1);
	const detail = Promise.withResolvers<Response>();
	serve = (path) => (path === root ? list(a) : detail.promise);
	changed();
	await tick();
	expect(reads(a.ref)).toHaveLength(2);
	expect(lookup(a.ref)).toBeUndefined();
	detail.resolve(Response.json(a));
	await tick();
	expect(lookup(a.ref)).toEqual(a);
	expect(index()?.pending.size).toBe(0);
	await client.decide(original, "approve");
	expect(posts).toHaveLength(1);
});

test("an open verification without a Stop target cannot revive that control from a stale list", async () => {
	const a = operation();
	const { target: _old, ...current } = a;
	serve = (path) => (path === root ? list(a) : Response.json(current));
	ready();
	await tick();
	await client.decide(shown(a.ref), "decline");
	await tick();
	const fresh = shown(a.ref);
	await client.stop(fresh);
	expect(posts).toHaveLength(1);
	expect(fresh).toEqual(current);
});

test("an exact denial hides a prior Stop target immediately, even while an unrelated detail hangs", async () => {
	const a = operation(),
		b = operation();
	const prior = { ...a, phase: "queued" };
	serve = (path) => (path === root ? list(b) : Response.json(prior));
	ready();
	const unwatch = client.watch(a.ref);
	await tick();
	const stale = shown(a.ref);
	const blocked = Promise.withResolvers<Response>();
	serve = (path) =>
		path === root ? list() : path.endsWith(b.ref) ? blocked.promise : denied();
	changed();
	await tick();
	expect(reads(b.ref)).toHaveLength(1);
	expect(reads(a.ref)).toHaveLength(2);
	expect(lookup(a.ref)).toBeUndefined();
	await client.stop(stale);
	expect(posts).toHaveLength(0);
	blocked.resolve(denied());
	await tick();
	changed();
	await tick();
	expect(reads(a.ref)).toHaveLength(2);
	expect(lookup(a.ref)).toBeUndefined();
	unwatch?.();
});

test("a late 404 during backoff cannot cancel a pending verification; a held watch alone does not poll", async () => {
	const a = operation(),
		absent = operation();
	const lost = Promise.withResolvers<Response>();
	serve = (path) => (path === root ? list(a) : denied());
	ready();
	const unwatch = client.watch(absent.ref);
	await tick();
	serve = (path) =>
		path === root ? list() : path.endsWith(a.ref) ? lost.promise : denied();
	await client.stop(shown(a.ref));
	await tick();
	await tick(limit);
	expect(lookup(a.ref)).toBeUndefined();
	lost.resolve(denied());
	await tick();
	const receipt: ApprovalDetail = { ...a, phase: "stopped", stoppedAt: a.at };
	serve = (path) =>
		path === root
			? list()
			: path.endsWith(a.ref)
				? Response.json(receipt)
				: denied();
	await tick(1000);
	expect(lookup(a.ref)).toEqual(receipt);
	expect(reads(a.ref)).toHaveLength(2);
	expect(reads(absent.ref)).toHaveLength(1);
	expect(posts).toHaveLength(1);
	unwatch?.();
});

test("a denial while a POST is outstanding cannot turn a reconnecting list into proof of its outcome", async () => {
	const a = operation();
	const ack = Promise.withResolvers<Response>();
	post = () => ack.promise;
	serve = () => list(a);
	ready();
	await tick();
	const press = client.decide(shown(a.ref), "approve");
	serve = (path) => (path === root ? list() : denied());
	changed();
	await tick();
	expect(lookup(a.ref)).toBeUndefined();
	store.dispatch({ type: "connection", status: "reconnecting" });
	expect(posts[0]?.signal.aborted).toBe(true);
	serve = (path) => (path === root ? list(a) : denied());
	ready();
	await tick();
	expect(lookup(a.ref)).toBeUndefined();
	expect(reads(a.ref)).toHaveLength(2);
	ack.resolve(Response.json({ ...a, phase: "queued" }));
	await press;
	changed();
	await tick();
	expect(lookup(a.ref)).toBeUndefined();
	expect(reads(a.ref)).toHaveLength(2);
	expect(posts).toHaveLength(1);
});

test("a POST is independent of a hanging refresh: its reply aborts the obsolete read and is never retried", async () => {
	const a = operation();
	serve = () => list(a);
	ready();
	await tick();
	const old = Promise.withResolvers<Response>();
	const ack = Promise.withResolvers<Response>();
	post = () => ack.promise;
	const press = client.stop(shown(a.ref));
	serve = () => old.promise;
	changed();
	await tick();
	const stale = gets.at(-1);
	const receipt: ApprovalDetail = { ...a, phase: "stopped", stoppedAt: a.at };
	serve = (path) => (path === root ? list() : Response.json(receipt));
	ack.resolve(
		Response.json({
			ref: a.ref,
			generation: a.generation,
			phase: "stopped",
			stoppedAt: a.at,
		}),
	);
	await press;
	await tick();
	expect(stale?.signal.aborted).toBe(true);
	expect(lookup(a.ref)).toEqual(receipt);
	old.resolve(list(a));
	await tick(limit * 2);
	expect(lookup(a.ref)).toEqual(receipt);
	expect(posts).toHaveLength(1);
	expect(posts[0]?.signal.aborted).toBe(false);
	expect(jest.getTimerCount()).toBe(0);
});
