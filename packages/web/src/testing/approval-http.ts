import { expect } from "bun:test";
import type { ManagedRef } from "pi-roundtable";
import { ADA_DISCORD, BOB_DISCORD, ORIGIN } from "./app-host.ts";
import { managedWeb } from "./managed-web.ts";

export type ApprovalHost = Awaited<ReturnType<typeof managedWeb>>;
export async function runWeb(
	check: (host: ApprovalHost) => Promise<void>,
	enabled = true,
) {
	const h = await managedWeb(enabled);
	try {
		await check(h);
	} finally {
		await h.close();
	}
}

export function login(
	h: ApprovalHost,
	actor = "owner",
	principal = actor === "owner2" ? BOB_DISCORD : ADA_DISCORD,
) {
	return async (
		suffix = "",
		body?: object,
		status = 200,
		overrides: Record<string, string> = {},
	) => {
		const response = await fetch(
			`http://localhost/console/api/approvals${suffix}`,
			{
				unix: h.socketPath,
				keepalive: false,
				headers: {
					"x-actor": actor,
					"x-approval-principal": encodeURIComponent(principal),
					origin: ORIGIN,
					"content-type": "application/json",
					...overrides,
				},
				...(body && { method: "POST", body: JSON.stringify(body) }),
			},
		);
		const text = await response.text();
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.status).toBe(status);
		if (status === 404) expect(text).toBe('{"error":"unavailable"}');
		if (status !== 200) {
			expect(text).not.toContain("Sample");
			return;
		}
		return JSON.parse(text) as unknown;
	};
}
export function decision(card: ManagedRef, choice = "approve") {
	return {
		generation: card.generation,
		choice,
		requestId: crypto.randomUUID(),
	};
}
