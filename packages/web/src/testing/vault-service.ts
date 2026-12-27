import { spyOn } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as network from "../vault/send.ts";
import {
	destination,
	fakeValue,
	localTransport,
	resolver,
} from "./vault-client.ts";

/** Only DNS and the last socket are changed. Exercise the real answer filters, TLS and custody. */
export async function vaultService() {
	const dir = mkdtempSync(join(tmpdir(), "local-vault-"));
	const cert = join(dir, "cert.pem");
	const key = join(dir, "key.pem");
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
	const ca = readFileSync(cert);
	const requests: string[] = [];
	const options = {
		beforeDns: async () => {},
		beforeReply: async () => {},
	};
	const server = createServer(
		{ cert: ca, key: readFileSync(key) },
		async (req, res) => {
			const path = req.url ?? "";
			requests.push(path);
			if (req.headers.authorization !== `Bearer ${fakeValue}`) {
				res.writeHead(403).end("wrong credential");
				return;
			}
			await options.beforeReply();
			if (path === "/lost") {
				req.socket.destroy();
				return;
			}
			res.writeHead(200, { "Content-Type": "text/plain" });
			res.end(path === "/echo" ? fakeValue : "made-up answer");
		},
	);
	await new Promise<void>((resolve, reject) =>
		server.once("error", reject).listen(0, "127.0.0.1", resolve),
	);
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("missing local port");
	const transport = localTransport(address.port, ca);
	const { resolveVault, sendVault } = network;
	const resolve = spyOn(network, "resolveVault").mockImplementation(
		async (host, consoleHost) => {
			await options.beforeDns();
			return resolveVault(host, consoleHost, resolver);
		},
	);
	const send = spyOn(network, "sendVault").mockImplementation(
		(pin, to, op, value) => sendVault(pin, to, op, value, { transport }),
	);
	return {
		requests,
		options,
		async close() {
			resolve.mockRestore();
			send.mockRestore();
			await new Promise<void>((done) => server.close(() => done()));
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
