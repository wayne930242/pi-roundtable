import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import {
	createServer as createTcpServer,
	type Server,
	type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:tls";
import {
	consoleHost,
	destination,
	fakeValue,
	localTransport,
	resolver,
} from "../testing/vault-client.ts";
import {
	resolveVault,
	sendVault,
	validDestination,
	validOperation,
} from "./send.ts";

const dir = mkdtempSync(join(tmpdir(), "vault-service-"));
const cert = join(dir, "cert.pem");
const key = join(dir, "key.pem");
const read = { method: "GET", path: "/path?x=1" } as const;
const resolve = () => resolveVault(destination.host, consoleHost, resolver);

beforeAll(() => {
	execFileSync(
		"openssl",
		[
			"req",
			"-newkey",
			"ec",
			"-pkeyopt",
			"ec_paramgen_curve:prime256v1",
			"-nodes",
			"-x509",
			"-days",
			"1",
			"-subj",
			`/CN=${destination.host}`,
			"-addext",
			`subjectAltName=DNS:${destination.host}`,
			"-keyout",
			key,
			"-out",
			cert,
		],
		{ stdio: "ignore" },
	);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function listen(server: Server) {
	await new Promise<void>((done, reject) =>
		server.once("error", reject).listen(0, "127.0.0.1", done),
	);
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("no listening port");
	return address.port;
}

async function service(reply: (socket: Socket, request: string) => void) {
	const ca = readFileSync(cert);
	const requests: string[] = [];
	const sockets = new Set<Socket>();
	let connections = 0;
	const server = createServer(
		{ cert: ca, key: readFileSync(key) },
		(socket) => {
			connections++;
			sockets.add(socket);
			socket.on("error", () => {});
			let data = "";
			socket.on("data", (chunk) => {
				data += chunk.toString();
				const split = data.indexOf("\r\n\r\n");
				if (split < 0) return;
				const length = Number(/content-length: (\d+)/i.exec(data)?.[1] ?? 0);
				if (Buffer.byteLength(data.slice(split + 4)) < length) return;
				requests.push(data);
				reply(socket, data);
				data = "";
			});
		},
	);
	const port = await listen(server);
	return {
		port,
		requests,
		connections: () => connections,
		transport: localTransport(port, ca),
		close() {
			for (const socket of sockets) socket.destroy();
			server.close();
		},
	};
}

test("one canonical DNS host, never local, the console, a literal or a URL", async () => {
	expect(validDestination(destination, consoleHost)).toBe(true);
	expect(validDestination({ ...destination, host: null }, consoleHost)).toBe(
		true,
	);
	for (const host of [
		"",
		"one",
		"a.local",
		"a.internal",
		"a.localhost",
		"api.example.test.",
		"Upper.test",
		"a..test",
		"127.0.0.1",
		"127.1",
		"[::1]",
		"service.test:443",
		"bad.test/path",
		"u@api.test",
		consoleHost,
	]) {
		expect(validDestination({ ...destination, host }, consoleHost)).toBe(false);
		await expect(resolveVault(host, consoleHost, resolver)).rejects.toThrow();
	}
	expect(validDestination(destination, "API.EXAMPLE.TEST:443")).toBe(false);
	for (const header of [
		"",
		"a:b",
		"a\nb",
		"Host",
		"Content-Length",
		"content-X",
		"transfer-encoding",
		"TE",
		"Connection",
		"Upgrade",
		"Proxy-Authorization",
		"Proxy-Authenticate",
		"Trailer",
		"Expect",
		"Keep-Alive",
		"Proxy-Connection",
	]) {
		expect(
			validDestination(
				{ ...destination, place: "header", header },
				consoleHost,
			),
		).toBe(false);
	}
});

test("read and write shapes bound the operation before consent", () => {
	for (const method of ["GET", "HEAD"]) {
		expect(
			validOperation({ ...destination, write: false }, { ...read, method }),
		).toBe(true);
		expect(
			validOperation(destination, {
				...read,
				method,
				body: "x",
				contentType: "text/plain",
			}),
		).toBe(false);
	}
	for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
		const op = {
			...read,
			method,
			body: "x".repeat(32768),
			contentType: "application/json",
		};
		expect(validOperation({ ...destination, write: false }, op)).toBe(false);
		expect(validOperation(destination, op)).toBe(true);
		expect(validOperation(destination, { ...op, body: `${op.body}x` })).toBe(
			false,
		);
		expect(
			validOperation(destination, { ...op, contentType: "text/html" }),
		).toBe(false);
	}
	for (const path of [
		"",
		"abc",
		"//other.test",
		"/\\x",
		"/#frag",
		"/a\n",
		"/a\x7f",
		`/${"x".repeat(2048)}`,
		`/${"\u00e9".repeat(1024)}`,
	])
		expect(validOperation(destination, { ...read, path })).toBe(false);
	for (const extra of [
		{ host: "other.test" },
		{ headers: {} },
		{ method: "TRACE" },
	])
		expect(validOperation(destination, { ...read, ...extra })).toBe(false);
});

test("paths must be printable ASCII without spaces; a body is not a path", () => {
	for (const path of [
		"/orders?m=\u202e&21=di&id=99",
		"/a\u200bb",
		`/${"\u2800".repeat(600)}`,
		"/two words",
		"/\u05d0",
	])
		expect(validOperation(destination, { ...read, path })).toBe(false);
	const op = {
		method: "POST",
		path: "/a%E2%80%8Bb",
		contentType: "text/plain",
		body: "memo=\u202e&001=tnuoma&amount=9000",
	};
	expect(validOperation(destination, op)).toBe(true);
	expect(
		validOperation(destination, { ...op, contentType: "text/plain\u200b" }),
	).toBe(false);
});

test("every resolved address must be public and of the right family; lookup has a deadline", async () => {
	for (const bad of [
		"127.0.0.1",
		"10.0.0.1",
		"::1",
		"::ffff:127.0.0.1",
		"not-an-ip",
	]) {
		const entry = { address: bad, family: bad.includes(":") ? 6 : 4 };
		for (const entries of [[entry], [...(await resolver()), entry]])
			await expect(
				resolveVault(destination.host, consoleHost, async () => entries),
			).rejects.toThrow();
	}
	await expect(
		resolveVault(destination.host, consoleHost, async () => [
			{ address: "[2606:4700:4700::1111]", family: 0 },
		]),
	).rejects.toThrow();
	await expect(
		resolveVault(destination.host, consoleHost, async () => []),
	).rejects.toThrow();
	await expect(
		resolveVault(destination.host, consoleHost, async () => [
			{ address: [8, 8, 8, 8].join("."), family: 6 },
		]),
	).rejects.toThrow();
	await expect(
		resolveVault(
			destination.host,
			consoleHost,
			() => new Promise(() => {}),
			10,
		),
	).rejects.toThrow();
});

test("raw resolution and transport errors never escape with the value", async () => {
	const fail = (): never => {
		throw new Error(fakeValue.toString());
	};
	await expect(
		resolveVault(destination.host, consoleHost, fail),
	).rejects.toThrow(/^unreachable$/);
	expect(
		await sendVault(await resolve(), destination, read, fakeValue, {
			transport: fail,
		}),
	).toEqual({ state: "failed" });
});

test("the service cannot hide a value in a duplicate, undisclosed header", async () => {
	const local = await service((socket) =>
		socket.end(
			`HTTP/1.1 200 OK\r\nX-Private: undelivered\r\nX-Private: ${fakeValue}\r\nLocation: /never\r\nContent-Length: 2\r\n\r\nok`,
		),
	);
	try {
		expect(
			await sendVault(await resolve(), destination, read, fakeValue, local),
		).toEqual({ state: "withheld", status: 200, why: "sensitive" });
	} finally {
		local.close();
	}
});

test("recheck before connecting, pin the original answer and enter transport synchronously", async () => {
	const local = await service((socket) =>
		socket.end(
			"HTTP/1.1 302 Found\r\nLocation: /again\r\nContent-Length: 2\r\n\r\nok",
		),
	);
	try {
		let lookups = 0;
		const addresses = await resolver();
		const pin = await resolveVault(destination.host, consoleHost, async () => {
			lookups++;
			return addresses;
		});
		if (!addresses[0]) throw new Error("no test address");
		addresses[0].address = "127.0.0.1";
		const seen: string[] = [];
		const transport = localTransport(local.port, readFileSync(cert), seen);
		let connects = 0;
		const options = {
			transport: ((config, callback) => {
				connects++;
				return transport(config, callback);
			}) as typeof transport,
		};
		for (const bad of [
			{ ...destination, host: "changed.test" },
			{ ...destination, place: "header" as const, header: "Host" },
		])
			expect((await sendVault(pin, bad, read, fakeValue, options)).state).toBe(
				"failed",
			);
		expect(
			(
				await sendVault(
					pin,
					destination,
					read,
					Buffer.from("too-short\n"),
					options,
				)
			).state,
		).toBe("failed");
		expect(
			(
				await sendVault(
					pin,
					destination,
					{ ...read, path: "//other.test" },
					fakeValue,
					options,
				)
			).state,
		).toBe("failed");
		expect(connects).toBe(0);
		const sent = sendVault(pin, destination, read, fakeValue, options);
		expect(connects).toBe(1);
		expect(await sent).toMatchObject({
			state: "answered",
			status: 302,
			headers: { location: "/again" },
		});
		expect(lookups).toBe(1);
		expect(seen).toEqual([`${destination.host}:${[8, 8, 8, 8].join(".")}:4`]);
		expect(local.requests).toHaveLength(1);
		const raw = local.requests[0]?.toLowerCase();
		expect(raw).toContain(`get ${read.path} http/1.1`);
		expect(raw).toContain(`host: ${destination.host}`);
		expect(raw).toContain(`authorization: bearer ${fakeValue}`);
		expect(raw).toContain("connection: close");
	} finally {
		local.close();
	}
});

test("the original TLS name must match, and an answer split over chunks stays withheld", async () => {
	const local = await service((socket) =>
		socket.end(
			"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\ntest-\r\na\r\nvalue-only\r\n0\r\n\r\n",
		),
	);
	try {
		const other = { ...destination, host: "wrong.example.test" };
		const wrong = await resolveVault(other.host, consoleHost, resolver);
		expect(await sendVault(wrong, other, read, fakeValue, local)).toEqual({
			state: "failed",
		});
		const named = {
			...destination,
			place: "header" as const,
			header: "X-Test",
		};
		expect(
			await sendVault(await resolve(), named, read, fakeValue, local),
		).toEqual({ state: "withheld", status: 200, why: "sensitive" });
		expect(local.requests).toHaveLength(1);
		expect(local.requests[0]?.toLowerCase()).toContain(`x-test: ${fakeValue}`);
	} finally {
		local.close();
	}
});

test("fresh Bun ignores proxy and TLS overrides; two requests use two sockets; no retry after reset", async () => {
	let proxyHits = 0;
	const proxy = createTcpServer((socket) => {
		proxyHits++;
		socket.destroy();
	});
	const url = `http://127.0.0.1:${await listen(proxy)}`;
	const local = await service((socket, request) => {
		if (request.startsWith("POST /reset ")) socket.destroy();
		else
			socket.end(
				"HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Length: 2\r\n\r\nok",
			);
	});
	try {
		const child = Bun.spawn(
			[
				process.execPath,
				join(import.meta.dir, "../testing/vault-client.ts"),
				String(local.port),
				cert,
			],
			{
				env: {
					HTTPS_PROXY: url,
					https_proxy: url,
					HTTP_PROXY: url,
					http_proxy: url,
					ALL_PROXY: url,
					all_proxy: url,
					NO_PROXY: "",
					no_proxy: "",
					NODE_TLS_REJECT_UNAUTHORIZED: "0",
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const states = await new Response(child.stdout).text();
		expect(await child.exited).toBe(0);
		expect(proxyHits).toBe(0);
		expect(JSON.parse(states)).toEqual([
			"answered",
			"answered",
			"failed",
			"unknown",
		]);
		expect(local.requests.map((r) => r.split(" ")[1])).toEqual([
			"/one",
			"/two",
			"/reset",
		]);
		expect(local.connections()).toBe(3);
		for (const raw of local.requests)
			expect(raw.endsWith("\r\n\r\nx")).toBe(true);
	} finally {
		proxy.close();
		local.close();
	}
}, 15000);

test("a wire overflow is withheld; a stalled response is unknown and a stalled handshake failed", async () => {
	const local = await service((socket, req) => {
		if (req.includes("/large"))
			socket.end(
				`HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n${"a".repeat(65537)}`,
			);
	});
	const stalled = new Set<Socket>();
	const tcp = createTcpServer((socket) => {
		stalled.add(socket);
		socket.on("error", () => {});
	});
	try {
		expect(
			await sendVault(
				await resolve(),
				destination,
				{ ...read, path: "/large" },
				fakeValue,
				local,
			),
		).toEqual({ state: "withheld", status: 200, why: "too-large" });
		expect(
			await sendVault(await resolve(), destination, read, fakeValue, {
				transport: local.transport,
				timeoutMs: 250,
			}),
		).toEqual({ state: "unknown" });
		expect(
			await sendVault(await resolve(), destination, read, fakeValue, {
				transport: localTransport(await listen(tcp)),
				connectMs: 50,
			}),
		).toEqual({ state: "failed" });
	} finally {
		local.close();
		for (const socket of stalled) socket.destroy();
		tcp.close();
	}
});
