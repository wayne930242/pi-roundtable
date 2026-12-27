import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { type RequestOptions, request } from "node:https";
import { isIP } from "node:net";
import { isPublicAddress } from "pi-roundtable/kit";
import { ANSWER_LIMIT, vaultAnswer } from "./answer.ts";
import { sendable } from "./checks.ts";
import {
	type VaultDestination,
	VaultError,
	type VaultOperation,
	type VaultResult,
} from "./types.ts";

const hopHeaders = new Set([
	"connection",
	"keep-alive",
	"proxy-connection",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
	"host",
	"expect",
]);

function validHost(host: string, consoleHost: string): boolean {
	if (
		typeof host !== "string" ||
		!host.includes(".") ||
		host.length > 253 ||
		isIP(host) ||
		/\.(local|internal|localhost)$/.test(host)
	)
		return false;
	if (
		host === consoleHost.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "")
	)
		return false;
	if (
		!host
			.split(".")
			.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
	)
		return false;
	try {
		// This also rules out abbreviated, octal and hexadecimal spellings of IPv4.
		return new URL(`https://${host}/`).hostname === host;
	} catch {
		return false;
	}
}

/** Use on save as well as immediately before connecting. A null host means storage only. */
export function validDestination(
	{ host, place, header, write }: VaultDestination,
	consoleHost: string,
): boolean {
	if (
		typeof write !== "boolean" ||
		(host !== null && !validHost(host, consoleHost))
	)
		return false;
	if (place === "bearer") return header === null;
	return (
		place === "header" &&
		typeof header === "string" &&
		/^[!#$%&'*+.^_`|~\w-]+$/.test(header) &&
		!hopHeaders.has(header.toLowerCase()) &&
		!/^content-/i.test(header)
	);
}

/** Only the operation goes here, never the note id, purpose or any caller-supplied headers. */
export function validOperation(
	destination: VaultDestination,
	input: unknown,
): input is VaultOperation {
	if (
		!destination.host ||
		!input ||
		typeof input !== "object" ||
		Array.isArray(input)
	)
		return false;
	if (
		Object.keys(input).some(
			(k) => !["method", "path", "body", "contentType"].includes(k),
		)
	)
		return false;
	const { method, path, body, contentType } = input as Record<string, unknown>;
	if (
		typeof path !== "string" ||
		!path.startsWith("/") ||
		path.startsWith("//") ||
		path.length > 2048 ||
		// Printable ASCII alone, so that the path on the card is the path that is sent.
		!/^[!-~]+$/.test(path) ||
		/[\\#]/.test(path)
	)
		return false;
	try {
		if (new URL(path, `https://${destination.host}/`).host !== destination.host)
			return false;
	} catch {
		return false;
	}
	if (method === "GET" || method === "HEAD")
		return body == null && contentType == null;
	if (
		!destination.write ||
		typeof method !== "string" ||
		!["POST", "PUT", "PATCH", "DELETE"].includes(method)
	)
		return false;
	if (body == null) return contentType == null;
	return (
		typeof body === "string" &&
		body.isWellFormed() &&
		Buffer.byteLength(body) <= 32 * 1024 &&
		(contentType === "application/json" ||
			contentType === "application/x-www-form-urlencoded" ||
			contentType === "text/plain")
	);
}

export type VaultResolver = (host: string) => Promise<readonly LookupAddress[]>;
export type VaultTransport = (
	options: RequestOptions,
	callback: (response: IncomingMessage) => void,
) => ClientRequest;

const vetted = Symbol("vetted");
export interface VaultPin {
	readonly [vetted]: true;
	readonly host: string;
	readonly consoleHost: string;
	readonly address: string;
	readonly family: number;
}

/** Call before the consent transaction. Copy the chosen address, not a mutable resolver object. */
export async function resolveVault(
	host: string,
	consoleHost: string,
	resolve: VaultResolver = (name) =>
		lookup(name, { all: true, verbatim: true }),
	timeoutMs = 5000,
): Promise<VaultPin> {
	if (!validHost(host, consoleHost)) throw new VaultError("destination");
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const entries = await Promise.race([
			resolve(host),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new VaultError("unreachable")),
					timeoutMs,
				);
			}),
		]);
		const first = entries[0];
		if (
			!first ||
			entries.some(
				({ address, family }) =>
					(family !== 4 && family !== 6) ||
					isIP(address) !== family ||
					!isPublicAddress(address),
			)
		)
			throw new VaultError("unreachable");
		return Object.freeze({
			[vetted]: true as const,
			host,
			consoleHost,
			address: first.address,
			family: first.family,
		});
	} catch {
		throw new VaultError("unreachable");
	} finally {
		clearTimeout(timer);
	}
}

interface SendOptions {
	/** Trusted test seams. Never taken from a note or tool. */
	transport?: VaultTransport;
	connectMs?: number;
	timeoutMs?: number;
}

/** No await between the final consent check and starting the one connection. */
export function sendVault(
	pin: VaultPin,
	destination: VaultDestination,
	op: VaultOperation,
	value: Buffer,
	options: SendOptions = {},
): Promise<VaultResult> {
	const plain = value.toString("utf8");
	if (
		!pin[vetted] ||
		pin.host !== destination.host ||
		!validDestination(destination, pin.consoleHost) ||
		!validOperation(destination, op) ||
		!sendable(plain)
	)
		return Promise.resolve({ state: "failed" });
	const headers: Record<string, string> = {
		Host: pin.host,
		Connection: "close",
		[destination.header ?? "Authorization"]:
			destination.place === "bearer" ? `Bearer ${plain}` : plain,
	};
	if (op.body != null && op.contentType) {
		headers["Content-Type"] = op.contentType;
		headers["Content-Length"] = String(Buffer.byteLength(op.body));
	}
	return new Promise((resolve) => {
		let client: ClientRequest | undefined;
		let connected = false;
		let ended = false;
		const fail = () => finish({ state: connected ? "unknown" : "failed" });
		const connectTimer = setTimeout(fail, options.connectMs ?? 5000);
		const timer = setTimeout(fail, options.timeoutMs ?? 30000);
		function finish(result: VaultResult) {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			clearTimeout(connectTimer);
			client?.destroy();
			resolve(result);
		}
		function secure() {
			connected = true;
			clearTimeout(connectTimer);
		}
		function receive(response: IncomingMessage) {
			secure();
			const status = response.statusCode;
			if (!status) return fail();
			const chunks: Buffer[] = [];
			let size = 0;
			const tooLarge = () => {
				finish({ state: "withheld", status, why: "too-large" });
				response.destroy();
			};
			response.on("error", fail).on("aborted", fail);
			if (
				op.method !== "HEAD" &&
				Number(response.headers["content-length"]) > ANSWER_LIMIT
			)
				return tooLarge();
			response.on("data", (chunk: Buffer) => {
				if (ended) return;
				size += chunk.length;
				if (size > ANSWER_LIMIT) return tooLarge();
				chunks.push(chunk);
			});
			response.on("end", () => {
				if (ended) return;
				if (!response.complete) return fail();
				try {
					finish(
						vaultAnswer(
							{
								status,
								headers: [...response.rawHeaders, ...response.rawTrailers],
								body: Buffer.concat(chunks, size),
							},
							value,
						),
					);
				} catch {
					fail();
				}
			});
		}
		try {
			client = (options.transport ?? request)(
				{
					hostname: pin.host,
					servername: pin.host,
					port: 443,
					method: op.method,
					path: op.path.replace(/[^!-~]/gu, (c) => encodeURIComponent(c)),
					headers,
					agent: false,
					rejectUnauthorized: true,
					family: pin.family,
					lookup: (_name, _opts, done) => done(null, pin.address, pin.family),
				},
				receive,
			);
			// Keep the parser's byte cap but do not silently discard late headers by count.
			client.maxHeadersCount = 0;
			client.on("socket", (socket) => socket.once("secureConnect", secure));
			client.on("error", fail);
			client.end(op.body ?? undefined);
		} catch {
			fail();
		}
	});
}
