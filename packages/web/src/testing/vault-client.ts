import { readFileSync } from "node:fs";
import { request } from "node:https";
import { resolveVault, sendVault, type VaultTransport } from "../vault/send.ts";

export const destination = {
	host: "api.example.test",
	place: "bearer",
	header: null,
	write: true,
} as const;
export const consoleHost = "console.example.test";
export const fakeValue = Buffer.from("test-value-only");
export const resolver = async () => [
	{ address: [8, 8, 8, 8].join("."), family: 4 },
	{ address: [1, 1, 1, 1].join("."), family: 4 },
];

/** Redirect only the final socket to a generated local test certificate and port. */
export function localTransport(
	port: number,
	ca?: Buffer,
	seen?: string[],
): VaultTransport {
	return (options, callback) =>
		request(
			{
				...options,
				port,
				ca,
				lookup(name, opts, done) {
					options.lookup?.(name, opts, (error, address, family) => {
						seen?.push(`${name}:${address}:${family}`);
						done(error, "127.0.0.1", 4);
					});
				},
			},
			callback,
		);
}

// A new runtime reads the proxy and TLS environment before importing node:https.
if (import.meta.main) {
	const port = Number(process.argv[2]);
	const ca = readFileSync(process.argv[3] ?? "");
	const states: string[] = [];
	for (const [path, trust] of [
		["/one", true],
		["/two", true],
		["/untrusted", false],
		["/reset", true],
	] as const) {
		const pin = await resolveVault(destination.host, consoleHost, resolver);
		const result = await sendVault(
			pin,
			destination,
			{ method: "POST", path, body: "x", contentType: "text/plain" },
			fakeValue,
			{
				transport: localTransport(port, trust ? ca : undefined),
				timeoutMs: 2000,
			},
		);
		states.push(result.state);
	}
	console.log(JSON.stringify(states));
}
