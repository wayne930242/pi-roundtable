import { expect, test } from "bun:test";
import { AGENTS, IDENTITY } from "../plugin-api/services.ts";
import { describeDb } from "../testing/database.ts";
import { testHost } from "../testing/test-host.ts";

describeDb("AGENTS.archiveSources", () => {
	test("checks the exact, live owner link and returns only unambiguous archived definitions on this team", async () => {
		const teamId = crypto.randomUUID();
		const ownerId = `reader-${teamId}`;
		const identity = { provider: "archive", subject: teamId };
		const host = await testHost({
			config: {
				team: { id: teamId },
				access: {
					owners: [
						{
							name: "Reader",
							principal: ownerId,
							identities: ["discord:100000000000000739", `archive:${teamId}`],
						},
					],
				},
			},
		});
		try {
			const { services } = host.context;
			const sql = host.context.database();
			const server = services.get(AGENTS);
			const other = crypto.randomUUID();
			const name = `old-${teamId.slice(0, 8)}`;
			const duplicate = `also-${teamId.slice(0, 8)}`;
			await sql`INSERT INTO agents (guild_id, name, display_name, prompt, avatar_prompt, status, parent, created_at)
				VALUES (${teamId}, ${name}, 'Old', 'private', '', 'archived', 'guide', '2026-01-01 00:00:00.000123+00'),
					(${teamId}, ${duplicate}, 'Old', '', '', 'archived', NULL, now()),
					(${other}, ${duplicate}, 'Elsewhere', '', '', 'active', NULL, now()),
					(${teamId}, 'active', 'Active', '', '', 'active', NULL, now()),
					(${other}, 'foreign', 'Foreign', '', '', 'archived', NULL, now())`;
			await sql`UPDATE agents SET origin='app:group.research' WHERE guild_id=${teamId} AND name=${name}`;
			const input = {
				ownerId,
				identity,
				names: [name, duplicate, "active", "foreign"],
			};
			const read = () => server.archiveSources?.(input);
			expect(await read()).toEqual({
				teamId,
				agents: [
					{
						name,
						parent: "guide",
						origin: "app:group.research",
						createdAt: "2026-01-01T00:00:00.000123Z",
						generation: "1767225600.000123",
					},
				],
			});
			await sql.begin(
				"isolation level repeatable read, read only",
				async (snapshot) => {
					await snapshot`SELECT 1`;
					await sql`UPDATE agents SET origin=NULL WHERE guild_id=${teamId} AND name=${name}`;
					expect(
						(await server.archiveSources?.({ ...input, snapshot }))?.agents[0]
							?.origin,
					).toBe("app:group.research");
					expect(
						await server.archiveSources?.({
							...input,
							snapshot,
							checkSession: async () => false,
						}),
					).toBeUndefined();
				},
			);
			expect((await read())?.agents[0]?.origin).toBeNull();
			expect(await server.archiveSources?.({ ...input, names: [] })).toEqual({
				teamId,
				agents: [],
			});
			expect(
				await server.archiveSources?.({
					...input,
					checkSession: async (tx) => {
						const [snapshot] =
							await tx`SELECT current_setting('transaction_isolation') AS isolation,
							current_setting('transaction_read_only') AS readonly`;
						expect(snapshot).toEqual({
							isolation: "repeatable read",
							readonly: "on",
						});
						return false;
					},
				}),
			).toBeUndefined();
			expect(
				await server.archiveSources?.({
					...input,
					identity: { ...identity, subject: other },
				}),
			).toBeUndefined();
			const people = services.get(IDENTITY);
			expect(await people.principalOf(`archive:${teamId}`)).toBe(ownerId);
			expect(await people.tierOf(ownerId)).toBe("owner");
			await sql`UPDATE principals SET disabled_at = now() WHERE id = ${ownerId}`;
			expect(await read()).toBeUndefined();
			await sql`UPDATE principals SET disabled_at = NULL WHERE id = ${ownerId}`;
			await sql`DELETE FROM principal_identities WHERE principal_id = ${ownerId}`;
			expect(await read()).toBeUndefined();
		} finally {
			await host.stop();
		}
	}, 20_000);
});
