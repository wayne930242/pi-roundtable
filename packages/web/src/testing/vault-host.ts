import { afterAll, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pocketHost } from "./pocket-host.ts";
import { destination, fakeValue } from "./vault-client.ts";

export function testKey() {
	const dir = mkdtempSync(join(tmpdir(), "vault-host-"));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));
	const keyFile = join(dir, "test.vault-key");
	writeFileSync(keyFile, Buffer.alloc(32, 51).toString("base64url"), {
		mode: 0o600,
	});
	return keyFile;
}
export const entry = {
	...destination,
	title: "Service",
	content: fakeValue.toString(),
};
export const principal = { "x-task-principal": "pocket-owner" };
export async function vaultHost(
	options: Parameters<typeof pocketHost>[3] = {},
) {
	const app = await pocketHost(true, false, [], {
		keyFile: testKey(),
		...options,
	});
	const replies: unknown[] = [];
	async function call(
		path: string,
		method = "GET",
		body?: object,
		status = 200,
	) {
		const r = await app.request(`/${path}`, method, body, "owner", principal);
		expect(r.status).toBe(status);
		expect(r.headers.get("cache-control")).toContain("no-store");
		const response = await r.json();
		if (!path.endsWith("/open") || status !== 200) replies.push(response);
		return response;
	}
	return { ...app, call, replies };
}
export type VaultHost = Awaited<ReturnType<typeof vaultHost>>;
