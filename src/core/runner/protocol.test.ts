import { describe, expect, test } from "bun:test";
import {
	confinedPath,
	encodeFrame,
	FrameError,
	FrameReader,
	isConversationId,
	MAX_FRAME_BYTES,
	parseClientFrame,
	parseServerFrame,
	RUNNER_CEILINGS,
	RUNNER_DEFAULTS,
	RUNNER_PROTOCOL_VERSION,
	scratchDirOf,
	workspaceDirOf,
} from "./protocol.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("framing", () => {
	test("a frame is one JSON line, and a reader joins chunks split anywhere", () => {
		const line = encodeFrame({ type: "ping", id: 1 });
		expect(line).toBe('{"type":"ping","id":1}\n');
		const reader = new FrameReader();
		const two = bytes(`${line}${encodeFrame({ type: "ping", id: 2 })}`);
		const seen: unknown[] = [];
		for (let at = 0; at < two.length; at += 5)
			seen.push(...reader.push(two.subarray(at, at + 5)));
		expect(seen).toEqual([
			{ type: "ping", id: 1 },
			{ type: "ping", id: 2 },
		]);
	});

	test("a multi-byte character split across chunks survives", () => {
		const reader = new FrameReader();
		const all = bytes(
			encodeFrame({ type: "ping", id: 3, note: "\u5713\u684c" }),
		);
		expect(reader.push(all.subarray(0, 31))).toEqual([]);
		expect(reader.push(all.subarray(31))).toEqual([
			{ type: "ping", id: 3, note: "\u5713\u684c" },
		]);
	});

	test("a line longer than the limit fails before its newline arrives, without buffering past it", () => {
		const reader = new FrameReader(64);
		expect(reader.push(bytes("x".repeat(60)))).toEqual([]);
		expect(() => reader.push(bytes("y".repeat(10)))).toThrow(FrameError);
		expect(() =>
			new FrameReader(64).push(bytes(`${"z".repeat(70)}\n`)),
		).toThrow(/64 bytes/);
	});

	test("a line exactly at the limit, newline excluded, is accepted", () => {
		const reader = new FrameReader(16);
		const body = '{"a":"12345678"}';
		expect(body.length).toBe(16);
		expect(reader.push(bytes(`${body}\n`))).toEqual([{ a: "12345678" }]);
	});

	test("the default limit is 16 MiB and the encoder refuses a frame over it", () => {
		expect(MAX_FRAME_BYTES).toBe(16 * 1024 * 1024);
		expect(() =>
			encodeFrame({ type: "x", data: "a".repeat(MAX_FRAME_BYTES) }),
		).toThrow(FrameError);
	});

	test("a line that is not JSON fails the stream", () => {
		expect(() => new FrameReader().push(bytes("not json\n"))).toThrow(
			FrameError,
		);
	});

	test("the largest file a request may carry still fits a frame in base64", () => {
		const encoded = Math.ceil(RUNNER_CEILINGS.maxFileBytes / 3) * 4;
		expect(encoded + 1024).toBeLessThan(MAX_FRAME_BYTES);
		expect(RUNNER_DEFAULTS.maxFileBytes).toBeLessThanOrEqual(
			RUNNER_CEILINGS.maxFileBytes,
		);
	});
});

describe("client frames", () => {
	const conversation = "discord_1_2";
	const dir = workspaceDirOf(conversation);

	test("hello carries the version and an optional token", () => {
		expect(
			parseClientFrame({ type: "hello", version: RUNNER_PROTOCOL_VERSION }),
		).toEqual({ type: "hello", version: 1 });
		expect(
			parseClientFrame({ type: "hello", version: 1, token: "abc" }),
		).toEqual({ type: "hello", version: 1, token: "abc" });
		expect(() => parseClientFrame({ type: "hello" })).toThrow(FrameError);
	});

	test("exec needs a conversation, a command, a cwd and limits within the ceilings", () => {
		const exec = {
			type: "exec",
			id: 4,
			conversation,
			command: "ls",
			cwd: dir,
			timeoutMs: 1000,
			maxOutputBytes: 100,
		};
		expect(parseClientFrame(exec)).toEqual(exec as never);
		for (const bad of [
			{ ...exec, id: 0 },
			{ ...exec, id: 1.5 },
			{ ...exec, conversation: "../x" },
			{ ...exec, command: 3 },
			{ ...exec, timeoutMs: RUNNER_CEILINGS.commandTimeoutMs + 1 },
			{ ...exec, timeoutMs: 0 },
			{ ...exec, maxOutputBytes: RUNNER_CEILINGS.maxOutputBytes + 1 },
			{ ...exec, extra: true },
		])
			expect(() => parseClientFrame(bad)).toThrow(FrameError);
	});

	test("file requests carry their own fields", () => {
		const data = Buffer.from("hi").toString("base64");
		for (const frame of [
			{ type: "read", id: 1, conversation, path: `${dir}/a`, maxBytes: 10 },
			{
				type: "write",
				id: 2,
				conversation,
				path: `${dir}/a`,
				data,
				maxBytes: 10,
			},
			{ type: "mkdir", id: 3, conversation, path: `${dir}/b` },
			{ type: "access", id: 4, conversation, path: `${dir}/a`, mode: "rw" },
			{ type: "stat", id: 5, conversation, path: dir },
			{ type: "detect-image", id: 6, conversation, path: `${dir}/a` },
			{ type: "remove-workspace", id: 7, conversation },
			{ type: "sweep", id: 8, keepDays: 30 },
			{ type: "ping", id: 9 },
			{ type: "abort", id: 9 },
		])
			expect(parseClientFrame(frame)).toEqual(frame as never);
		expect(() =>
			parseClientFrame({
				type: "access",
				id: 4,
				conversation,
				path: dir,
				mode: "x",
			}),
		).toThrow(FrameError);
		expect(() =>
			parseClientFrame({
				type: "write",
				id: 2,
				conversation,
				path: `${dir}/a`,
				data: "not base64!",
				maxBytes: 10,
			}),
		).toThrow(FrameError);
		expect(() =>
			parseClientFrame({ type: "sweep", id: 1, keepDays: -1 }),
		).toThrow(FrameError);
		expect(() => parseClientFrame({ type: "launch", id: 1 })).toThrow(
			FrameError,
		);
	});
});

describe("server frames", () => {
	test("every reply kind parses, and a reply of another shape fails", () => {
		for (const frame of [
			{ type: "welcome", version: 1 },
			{ type: "ok", id: 1, result: { data: "" } },
			{ type: "error", id: 1, code: "outside", message: "no" },
			{ type: "error", code: "auth", message: "no" },
			{ type: "data", id: 1, data: "aGk=" },
			{ type: "exit", id: 1, code: 0, cut: false, timedOut: false },
		])
			expect(parseServerFrame(frame)).toEqual(frame as never);
		expect(() =>
			parseServerFrame({ type: "error", id: 1, code: "weird", message: "" }),
		).toThrow(FrameError);
		expect(() => parseServerFrame({ type: "exit", id: 1, code: 0 })).toThrow(
			FrameError,
		);
	});
});

describe("paths", () => {
	test("conversation ids are channel segments, never a dot name or a path", () => {
		expect(isConversationId("discord_123_456")).toBe(true);
		expect(isConversationId("web-abc")).toBe(true);
		for (const bad of ["", ".state", "..", "a/b", "a.b", "x".repeat(201)])
			expect(isConversationId(bad)).toBe(false);
	});

	test("a workspace and its scratch dir sit under the runner's root", () => {
		expect(workspaceDirOf("c1")).toBe("/roundtable-runner/ws/c1");
		expect(scratchDirOf("c1")).toBe("/roundtable-runner/ws/c1/.tmp");
		expect(workspaceDirOf("c1", "/tmp/w")).toBe("/tmp/w/c1");
	});

	test("confinement is lexical: inside stays, .. and other roots are refused", () => {
		const dir = "/roundtable-runner/ws/c1";
		expect(confinedPath(dir, dir)).toBe(dir);
		expect(confinedPath(dir, `${dir}/a/./b/../c`)).toBe(`${dir}/a/c`);
		for (const bad of [
			`${dir}/..`,
			`${dir}/../c2/x`,
			"/roundtable-runner/ws/c10",
			"/etc/passwd",
			"relative/path",
			`${dir}/a\u0000b`,
		])
			expect(confinedPath(dir, bad)).toBeUndefined();
	});
});
