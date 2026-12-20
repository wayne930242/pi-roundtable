import { afterEach, expect, spyOn, test } from "bun:test";
import {
	APP_PROTOCOL_VERSION,
	type ApprovalDetail,
	type ManagedApprovalView,
} from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { waitingIndex } from "./lib/approval-index.ts";

const viewer = "owner";
const ready = () =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		approvals: true,
		principal: viewer,
		name: viewer,
		uploads: { perMessage: 0, maxBytes: 0 },
	});
const find = (ref: string) => store.getState().approvals?.byRef.get(ref);
const settle = () => Bun.sleep(10);
const make = (): ManagedApprovalView => ({
	kind: "managed",
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	presenter: "Source",
	requester: "Requester",
	message: "One action",
	phase: "open",
	at: new Date().toISOString(),
	expiresAt: new Date(Date.now() + 90000).toISOString(),
	origin: { kind: "personal", scheduled: true, turnId: crypto.randomUUID() },
});
let restore: () => void;
function route(
	handle: (path: string, init: RequestInit) => Response | Promise<Response>,
) {
	const spy = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init,
	) => handle(String(url), init ?? {})) as typeof fetch);
	restore = () => spy.mockRestore();
}
afterEach(() => {
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: crypto.randomUUID(),
		name: "other",
		uploads: { perMessage: 0, maxBytes: 0 },
	});
	restore();
});

test("a cold locator gets only its authorized receipt; a refused detail cannot pick the other operation", async () => {
	const old = make(),
		active = make(),
		denied = make();
	const receipt: ApprovalDetail = { ...old, phase: "expired" };
	const paths: string[] = [];
	route((path) => {
		paths.push(path);
		if (path === "api/approvals")
			return Response.json({ cards: [active], native: [] });
		return path === `api/approvals/${old.ref}`
			? Response.json(receipt)
			: new Response(null, { status: 404 });
	});
	ready();
	const stop = store.approvals.watch(old.ref),
		unwatch = store.approvals.watch(denied.ref);
	expect(store.approvals.watch("invalid")).toBeUndefined();
	await settle();
	expect(find(old.ref)).toEqual(receipt);
	expect(store.getState().approvals?.inline.has(old.ref)).toBe(false);
	expect(find(denied.ref)).toBeUndefined();
	expect(paths).toContain(`api/approvals/${denied.ref}`);
	expect(waitingIndex(store.getState()).map((row) => row.id)).toEqual([
		active.ref,
	]);
	stop?.();
	unwatch?.();
});

test("only reads retry after a transient error; a disconnected reply can neither spend Stop nor restore an old grant", async () => {
	const first = make(),
		next = make();
	let lists = 0;
	const post = Promise.withResolvers<Response>();
	const writes: string[] = [];
	route((path, init) => {
		if (init.method === "POST") {
			writes.push(path);
			return post.promise;
		}
		if (path !== "api/approvals") return new Response(null, { status: 404 });
		lists++;
		if (lists === 1) return new Response(null, { status: 503 });
		return Response.json({ cards: [lists === 2 ? first : next], native: [] });
	});
	ready();
	await settle();
	expect(find(first.ref)).toBeUndefined();
	await Bun.sleep(1100);
	const card = find(first.ref);
	if (!card) throw new Error("missing retry");
	await store.approvals.stop(card);
	const sent = store.approvals.decide(card, "approve");
	store.dispatch({ type: "connection", status: "reconnecting" });
	expect(find(first.ref)).toBeUndefined();
	ready();
	await settle();
	post.resolve(
		Response.json({
			...first,
			phase: "queued",
			decision: { choice: "approve", at: first.at },
		}),
	);
	await sent;
	expect(find(first.ref)).toBeUndefined();
	expect(find(next.ref)).toEqual(next);
	expect(writes).toEqual([`api/approvals/${first.ref}/decision`]);
});

test("Stop during an unanswered decision uses only this target and cannot be undone by a late acknowledgement", async () => {
	const op = { ...make(), target: crypto.randomUUID() };
	const ack = Promise.withResolvers<Response>();
	const calls: string[] = [];
	const stopped: ApprovalDetail = {
		...op,
		phase: "cancelled",
		stoppedAt: op.at,
	};
	route((path, init) => {
		if (init.method === "POST") calls.push(path);
		if (path.endsWith("/decision")) return ack.promise;
		if (path.endsWith("/stop"))
			return Response.json({
				ref: op.ref,
				generation: op.generation,
				phase: "cancelled",
				stoppedAt: op.at,
			});
		if (path === `api/approvals/${op.ref}`) return Response.json(stopped);
		return Response.json({ cards: [op], native: [] });
	});
	ready();
	await settle();
	const card = find(op.ref);
	if (!card) throw new Error("missing operation");
	const press = store.approvals.decide(card, "approve");
	await Promise.all([store.approvals.stop(card), store.approvals.stop(card)]);
	await settle();
	expect(find(op.ref)).toEqual(stopped);
	ack.resolve(
		Response.json({
			...op,
			phase: "queued",
			decision: { choice: "approve", at: op.at },
		}),
	);
	await press;
	await settle();
	expect(find(op.ref)).toEqual(stopped);
	expect(calls).toEqual([
		`api/approvals/${op.ref}/decision`,
		`api/approvals/${op.ref}/stop`,
	]);
});

test("expiry without a socket signal locks the occurrence and a delayed list cannot bring it back", async () => {
	const op = make();
	op.expiresAt = new Date(Date.now() + 100).toISOString();
	const calls: string[] = [];
	route((path) => {
		calls.push(path);
		return path === "api/approvals"
			? Response.json({ cards: [op], native: [] })
			: new Response(null, { status: 404 });
	});
	ready();
	await settle();
	const card = find(op.ref);
	if (!card) throw new Error("missing expiring card");
	await Bun.sleep(130);
	await store.approvals.decide(card, "approve");
	expect(find(op.ref)).toBeUndefined();
	expect(calls).not.toContain(`api/approvals/${op.ref}/decision`);
});
