import { expect, test } from "bun:test";
import { HttpError } from "../../app/api-http.ts";
import type { OwnerAppOptions } from "../../app/app-options.ts";
import { reopened } from "./login.ts";

/** A host that finds this person behind any login. */
const hostOf = (id: string, tier: string) =>
	({
		authMode: "verifier",
		agents: { team: { teamId: "team" } },
		gate: { onChanged: () => () => undefined },
		authenticator: {
			recheck: async () => ({
				visitor: {
					principal: { id, displayName: "Someone" },
					speakerId: "test:someone",
					tier,
				},
			}),
		},
	}) as unknown as OwnerAppOptions;

test("a missing login cannot reopen a row even with a permissive verifier", async () => {
	await expect(
		reopened(hostOf("me", "owner"), { team: "team", owner: "me" }),
	).rejects.toThrow(HttpError);
});

test("a login that a row kept opens the Spaces of its own owner, as long as he is one", async () => {
	const login = { actor: { provider: "test", subject: "someone" } } as never;
	const open = (id: string, tier: string, team = "team") =>
		reopened(hostOf(id, tier), { team, owner: "me" }, login).then(
			({ me, close }) => {
				close();
				return me;
			},
			(error: unknown) => (error instanceof HttpError ? error.status : error),
		);
	expect(await open("me", "owner")).toBe("me");
	expect(await open("other", "owner")).toBe(404);
	expect(await open("me", "member")).toBe(404);
	expect(await open("me", "owner", "another team")).toBe(404);
});
