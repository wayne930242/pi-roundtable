import { expect, spyOn, test } from "bun:test";
import type {
	ApprovalSnapshot,
	ManagedApprovalView,
	RoomView,
} from "../src/api-types.ts";
import { ApprovalBook } from "./lib/approval-book.ts";
import {
	emptyIndex,
	nativeAnswer,
	type WaitingScope,
	waitingIndex,
} from "./lib/approval-index.ts";
import { approvalSource } from "./lib/approval-presentation.ts";
import { initialState, type RoomsState, reduce } from "./lib/rooms.ts";

const at = new Date().toISOString();
const room = (key: string, extra: Partial<RoomView> = {}): RoomView => ({
	key,
	kind: "agent",
	name: key,
	displayName: "Same name",
	home: false,
	typing: false,
	readOnly: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
	...extra,
});
function setup() {
	return reduce(
		{
			...initialState(),
			connection: "open",
			principal: { id: "owner", name: "Reader" },
		},
		{
			type: "rooms_loaded",
			rooms: [
				room("source"),
				room("other"),
				room("thread", { kind: "thread", parent: "source" }),
				room("helper", {
					helper: {
						parent: "other",
						parentName: "Same name",
						origin: "thread",
					},
				}),
			],
		},
	);
}
const managed = (
	extra: Partial<ManagedApprovalView> = {},
): ManagedApprovalView => ({
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	kind: "managed",
	at,
	expiresAt: new Date(Date.now() + 90000).toISOString(),
	phase: "open",
	message: "One action",
	requester: "Reader",
	presenter: "Same name",
	origin: { kind: "web", room: "helper", seat: "seat-one", turnId: "turn" },
	...extra,
});
const ids = (state: RoomsState, scope?: WaitingScope) =>
	waitingIndex(state, scope).map((row) => row.id);
const book = {
	team: "team",
	owner: "owner",
	taskId: "task",
	conversationId: "current",
	assignmentVersion: 9,
};

test("a single waiting index includes no-slot, task, personal and ordinary work without inferring any room from names", () => {
	let state = setup();
	const source = managed(),
		sibling = managed({
			origin: {
				kind: "web",
				room: "other",
				seat: "seat-two",
				turnId: "turn",
				scheduled: true,
			},
		});
	const task = managed({
		origin: { kind: "task", ...book, turnId: "task-turn", agent: "source" },
	});
	const foreign = managed({
		origin: {
			kind: "task",
			...book,
			owner: "other",
			turnId: "task-turn",
			agent: "source",
		},
	});
	const personal = managed({
		origin: { kind: "personal", scheduled: true, turnId: "personal" },
	});
	const cards = [task, personal, foreign, source, source, sibling];
	state = reduce(state, {
		type: "prompt",
		room: "thread",
		prompt: {
			kind: "ask",
			at,
			id: "ask",
			title: "Question",
			question: "When?",
			options: [],
			multi: false,
			allowOther: true,
		},
	});
	const ordinary = {
		id: "ordinary",
		title: "Approval",
		kind: "approval",
		purpose: "action",
		message: "One action",
		at,
	} as const;
	state = reduce(state, { type: "prompt", room: "thread", prompt: ordinary });
	state = reduce(state, {
		type: "prompt",
		room: "thread",
		prompt: { ...ordinary, id: "denied" },
	});
	const snapshot: ApprovalSnapshot = {
		cards,
		native: [
			{ kind: "ordinary", prompt: "ordinary", canDecide: true },
			{ kind: "ordinary", prompt: "denied", canDecide: false },
		],
	};
	state.approvals = new ApprovalBook().snapshot(snapshot, state);
	expect(ids(state)).toEqual(
		[source.ref, task.ref, personal.ref, sibling.ref, "ask", "ordinary"].sort(),
	);
	expect(ids(state, { room: "source" })).toEqual(
		[source.ref, "ask", "ordinary"].sort(),
	);
	expect(
		ids({
			...state,
			connection: "reconnecting",
			approvals: emptyIndex("unavailable"),
		}),
	).toEqual(["ask"]);
	expect(ids(state, { room: "helper" })).toEqual([source.ref]);
	expect(ids(state, { room: "helper", seat: "seat-one" })).toEqual([
		source.ref,
	]);
	expect(ids(state, { room: "helper", seat: "seat-two" })).toEqual([]);
	expect(ids(state, { room: "other" })).toEqual([sibling.ref]);
	expect(ids(state, book)).toEqual([task.ref]);
	for (const mismatch of [
		{ owner: "other" },
		{ team: "other" },
		{ taskId: "other" },
		{ conversationId: "other" },
		{ assignmentVersion: 10 },
	])
		expect(ids(state, { ...book, ...mismatch })).toEqual([]);
	expect(approvalSource(personal, state.rooms)?.label).toContain(
		"Personal schedule",
	);
	expect(
		approvalSource(
			task,
			state.rooms,
			[
				{
					...book,
					agent: "source",
					assignmentVersion: 10,
					readOnly: false,
					placement: 1,
					placedAt: at,
					updatedAt: at,
					revision: 1,
					status: "waiting",
					title: "Replacement",
				},
			],
			book.owner,
		)?.label,
	).not.toContain("Replacement");
	expect(Object.keys(state.rooms)).toEqual([
		"source",
		"other",
		"thread",
		"helper",
	]);
});

test("the native UUID joins one eligible operation; rejected hints, mismatched original slots and expired cards never participate", () => {
	const slot = crypto.randomUUID();
	const frame = {
		kind: "approval",
		id: slot,
		at,
		title: "Approval",
		message: "Check",
		purpose: "action",
		speakerOnly: true,
		approvers: ["Reader"],
	} as const;
	const state = reduce(setup(), {
		type: "prompt",
		room: "helper",
		prompt: { ...frame, approvers: [] },
	});
	const held = managed({
		prompt: slot,
		frame: { ...frame, approvers: ["Reader"] },
	});
	const authority = new ApprovalBook();
	const list = (cards: ManagedApprovalView[], canDecide: boolean) =>
		authority.snapshot(
			{ cards, native: [{ prompt: slot, kind: "managed", canDecide }] },
			state,
		);
	state.approvals = list([held], false);
	expect(ids(state)).toEqual([]);
	expect(nativeAnswer(state.approvals, slot)).toBe(false);
	state.approvals = list([held], true);
	expect(ids(state)).toEqual([held.ref]);
	expect(waitingIndex(state)[0]).toMatchObject({ id: held.ref, prompt: slot });
	expect(nativeAnswer(state.approvals, slot)).toBe(false);
	for (const invalid of [
		{ ...held, generation: crypto.randomUUID() },
		{ ...held, ref: crypto.randomUUID() },
		{ ...held, frame: { ...frame, approvers: [], id: crypto.randomUUID() } },
		{
			...held,
			origin: {
				kind: "web",
				room: "other",
				seat: "seat-one",
				turnId: "turn",
			} as const,
		},
		{
			...held,
			origin: {
				kind: "web",
				room: "helper",
				seat: "seat-two",
				turnId: "turn",
			} as const,
		},
		managed({ expiresAt: new Date(0).toISOString() }),
	])
		expect(list([invalid], true).open).toHaveLength(0);
	authority.close(slot);
	expect(list([held], true).open).toHaveLength(0);
});

test("a fast client clock is not an authoritative terminal receipt", () => {
	const book = new ApprovalBook(),
		state = setup(),
		card = managed();
	const list = () => book.snapshot({ cards: [card], native: [] }, state);
	const clock = spyOn(Date, "now").mockReturnValue(
		Date.parse(card.expiresAt) + 1000,
	);
	try {
		expect(list().open).toEqual([]);
	} finally {
		clock.mockRestore();
	}
	expect(list().open).toEqual([card]);
});

test("receipts and Stop never downgrade to a replayed open or earlier execution phase", () => {
	const state = setup(),
		authority = new ApprovalBook(),
		op = managed();
	const list = () => authority.snapshot({ cards: [op], native: [] }, state);
	const index = list();
	const active = authority.receipt(index, "owner", op.ref, {
		...op,
		phase: "dispatched",
	});
	expect(active?.open).toEqual([]);
	expect(list().open).toEqual([]);
	expect(
		authority.receipt(index, "owner", op.ref, { ...op, phase: "queued" }),
	).toBeUndefined();
	authority.stopped(op.ref);
	expect(
		authority.receipt(index, "owner", op.ref, { ...op, phase: "dispatched" }),
	).toBeUndefined();
	expect(
		authority
			.receipt(index, "owner", op.ref, { ...op, phase: "stopped" })
			?.byRef.get(op.ref),
	).toMatchObject({ phase: "stopped" });
});
