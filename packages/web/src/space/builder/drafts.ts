import type { SQL, TransactionSQL } from "bun";
import { missing } from "../../app/task-http.ts";
import type { BuildSource, SpaceDraft } from "../api-types.ts";
import type { Scope } from "./plan.ts";
import type { Talk } from "./turns.ts";

type Db = SQL | TransactionSQL;

/** A draft can only be created by dispatch. Recheck inside the owner's lock on writes:
 * it may already have become a Space since the page loaded. */
export async function checkDraft(sql: Db, { team, owner, draft }: Talk) {
	if (!draft) return;
	const [found] =
		await sql`SELECT 1 FROM web_space_turns WHERE team_id=${team} AND owner_id=${owner}
		AND space_id IS NULL AND draft=${draft} AND at > clock_timestamp()-interval '7 days' LIMIT 1`;
	if (!found) throw missing();
}

/** The last request can be the owner's answer. Keep the last knight's name on the shelf. */
export async function draftsOf(
	sql: Db,
	{ team, owner }: Scope,
): Promise<SpaceDraft[]> {
	const rows: (Omit<SpaceDraft, "question" | "title"> & {
		question: string | null;
		title: string | null;
	})[] = await sql`WITH talks AS (
		SELECT DISTINCT ON (draft) draft, seq, coalesce(state, 'say') AS state,
			CASE WHEN kind='say' THEN body->>'text' END AS question, body #>> '{plan,drawing,space}' AS title
		FROM web_space_turns WHERE team_id=${team} AND owner_id=${owner} AND space_id IS NULL
		AND draft IS NOT NULL AND kind <> 'me' AND at > clock_timestamp()-interval '7 days'
		ORDER BY draft, seq DESC)
		SELECT d.draft::text AS id, d.state, d.question, d.title,
			(SELECT body->>'text' FROM web_space_turns WHERE team_id=${team} AND owner_id=${owner}
			AND space_id IS NULL AND draft=d.draft AND kind='me' AND body ? 'asked' ORDER BY seq LIMIT 1) AS topic,
			jsonb_build_object('agent', a.asked->>'knight','name',a.asked->>'name') AS "from"
		FROM talks d CROSS JOIN LATERAL (SELECT body->'asked' AS asked FROM web_space_turns
			WHERE team_id=${team} AND owner_id=${owner} AND space_id IS NULL AND draft=d.draft AND body ? 'asked'
			ORDER BY seq DESC LIMIT 1) a ORDER BY d.seq DESC`;
	return rows.map(({ question, title, ...draft }) => ({
		...draft,
		...(question && { question }),
		...(title && { title }),
	}));
}

export async function versionsBy(
	sql: Db,
	{ team, owner }: Scope,
	space: string,
	versions: number[],
) {
	const rows: { n: number; from: BuildSource }[] = await sql`SELECT v.n,
		jsonb_build_object('agent',t.body #>> '{asked,knight}','name',t.body #>> '{asked,name}') AS "from"
		FROM web_space_versions v JOIN web_space_turns t ON t.team_id=v.team_id AND t.owner_id=v.owner_id AND t.id=v.plan_id
		WHERE v.team_id=${team} AND v.owner_id=${owner} AND v.space_id=${space} AND v.n=ANY(${sql.array(versions, "INT4")}) AND t.body ? 'asked'`;
	return new Map(rows.map(({ n, from }) => [n, from]));
}

/** Only owned books get a byline or a hint about a private drawing. */
export async function bylines(
	sql: Db,
	{ team, owner }: Scope,
	archived: boolean,
) {
	const rows: {
		id: string;
		agent: string | null;
		name: string;
		waiting: boolean;
	}[] = await sql`SELECT s.id::text,
		t.body #>> '{asked,knight}' AS agent,t.body #>> '{asked,name}' AS name,
		EXISTS (SELECT FROM web_space_turns p WHERE p.team_id=s.team_id AND p.owner_id=s.owner_id
			AND p.space_id=s.id AND p.state='open' AND p.body ? 'asked') AS waiting
		FROM web_spaces s JOIN web_space_versions v ON v.team_id=s.team_id AND v.owner_id=s.owner_id AND v.space_id=s.id AND v.n=s.cur
		LEFT JOIN web_space_turns t ON t.team_id=v.team_id AND t.owner_id=v.owner_id AND t.id=v.plan_id
		WHERE s.team_id=${team} AND s.owner_id=${owner} AND (s.archived_at IS NOT NULL)=${archived}`;
	return new Map(
		rows.map(({ id, agent, name, waiting }) => [
			id,
			{
				...(agent && { from: { agent, name } }),
				...(waiting && { waiting: true as const }),
			},
		]),
	);
}
