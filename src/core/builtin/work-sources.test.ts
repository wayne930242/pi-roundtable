import { expect, test } from "bun:test";
import { AGENTS } from "../plugin-api/services.ts";
import { describeDb } from "../testing/database.ts";
import { testHost } from "../testing/test-host.ts";

describeDb("AGENTS.workSources", () => {
	test("scopes both kinds to a live owner, exact identity and unique active team generation", async () => {
		const teamId = crypto.randomUUID();
		const ownerId = `work-reader-${teamId}`;
		const identity = { provider: "reader", subject: teamId };
		const host = await testHost({
			config: {
				team: { id: teamId },
				access: {
					owners: [
						{
							name: "Reader",
							principal: ownerId,
							identities: ["discord:100000000000000839", `reader:${teamId}`],
						},
					],
				},
			},
		});
		try {
			const sql = host.context.database();
			const server = host.context.services.get(AGENTS);
			const agent = `a-${teamId.slice(0, 8)}`;
			const group = `g-${teamId.slice(0, 8)}`;
			await sql`INSERT INTO agents (guild_id,name,display_name,prompt,avatar_prompt,created_at)
				VALUES (${teamId},${agent},'A','private','','2026-01-01 00:00:00.000123+00')`;
			await sql`INSERT INTO agent_groups (guild_id,name,display_name,members,host)
				VALUES (${teamId},${group},'G','[]',${agent})`;
			const input = { ownerId, identity, agents: [agent], groups: [group] };
			const read = () => server.workSources?.(input);
			expect((await read())?.rooms).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						kind: "agent",
						name: agent,
						createdAt: "2026-01-01T00:00:00.000123Z",
						generation: "1767225600.000123",
					}),
					expect.objectContaining({ kind: "group", name: group }),
				]),
			);
			expect(
				await server.workSources?.({
					...input,
					checkSession: async (tx) => {
						const [row] =
							await tx`SELECT current_setting('transaction_read_only') AS mode`;
						expect(row.mode).toBe("on");
						return false;
					},
				}),
			).toBeUndefined();
			expect(
				await server.workSources?.({
					...input,
					identity: { ...identity, subject: "wrong" },
				}),
			).toBeUndefined();
			let records = 0;
			const write = async (target: typeof input) =>
				server.workSources?.({
					...target,
					record: async (_tx, snapshot) => {
						records++;
						expect([...snapshot.rooms]).toEqual([
							{
								kind: "agent",
								name: agent,
								displayName: "A",
								generation: "1767225600.000123",
								createdAt: "2026-01-01T00:00:00.000123Z",
								parent: null,
								origin: null,
							},
						]);
						// Another connection cannot change the grant or replace the definition during the append.
						expect(
							await sql`SELECT 1 FROM principals WHERE id=${ownerId} FOR UPDATE SKIP LOCKED`,
						).toHaveLength(0);
						expect(
							await sql`SELECT 1 FROM principal_roles WHERE principal_id=${ownerId} AND role='owner' FOR UPDATE SKIP LOCKED`,
						).toHaveLength(0);
						expect(
							await sql`SELECT 1 FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject} FOR UPDATE SKIP LOCKED`,
						).toHaveLength(0);
						expect(
							await sql`SELECT 1 FROM agents WHERE guild_id=${teamId} AND name=${agent} FOR UPDATE SKIP LOCKED`,
						).toHaveLength(0);
					},
				});
			expect(await write(input)).toBeUndefined();
			const single = { ...input, groups: [] };
			await write(single);
			expect(records).toBe(1);
			await sql`UPDATE agents SET status='archived' WHERE guild_id=${teamId} AND name=${agent}`;
			await write(single);
			expect(records).toBe(1);
			await sql`INSERT INTO agent_groups (guild_id,name,display_name,members,host)
				VALUES (${crypto.randomUUID()},${group},'G','[]',${agent})`;
			expect(await read()).toEqual({ teamId, rooms: [] });
			await sql`DELETE FROM principal_identities WHERE principal_id=${ownerId}`;
			expect(await read()).toBeUndefined();
			expect(await server.workSources?.({ ...input, identity: null })).toEqual({
				teamId,
				rooms: [],
			});
			await sql`UPDATE principals SET disabled_at=now() WHERE id=${ownerId}`;
			expect(
				await server.workSources?.({ ...input, identity: null }),
			).toBeUndefined();
		} finally {
			await host.stop();
		}
	}, 20000);
});
