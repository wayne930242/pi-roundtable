import type { SQL, TransactionSQL } from "bun";
import { ToolRefusal } from "pi-roundtable";
import { missing } from "../../app/task-http.ts";
import type { SpaceAccess } from "../access.ts";
import type { BuildSource, SpaceDraft } from "../api-types.ts";
import { read, requestId } from "../input.ts";
import { SpaceError } from "../refusal.ts";
import { seenOf } from "./input.ts";
import { isAs, type Scope } from "./plan.ts";
import { busyIn, inTalk, lockTalk, type Talk, turnOf } from "./turns.ts";

type Db = SQL | TransactionSQL;

/** A draft can only be created by dispatch. Recheck inside the owner's lock on writes:
 * it may already have become a Space since the page loaded. */
async function headOf(sql: Db, talk: Talk) {
	const [head]: { id: string; discarded: boolean }[] =
		await sql`SELECT id::text, body ? 'discarded' AS discarded FROM web_space_turns
		WHERE ${inTalk(sql, talk)} AND at > clock_timestamp()-interval '7 days'
		ORDER BY seq DESC LIMIT 1`;
	if (!head) throw missing();
	return head;
}

export async function discardedDraft(sql: Db, talk: Talk) {
	return !!talk.draft && (await headOf(sql, talk)).discarded;
}

export async function checkDraft(sql: Db, talk: Talk, knight = false) {
	if (!(await discardedDraft(sql, talk))) return;
	if (knight)
		throw new ToolRefusal(
			"He put away this draft. Do not start it again unless he asks.",
		);
	throw missing();
}

/** Mark the whole talk, not just its last plan: earlier plan links must close too.
 * Keep the rows for the hourly count and for jobs that reattach after a restart. */
export async function discardDraft(
	sql: SQL,
	access: SpaceAccess,
	request: Request,
) {
	const {
		draft: key,
		last: id,
		...seen
	} = await read(request, "draft", "last", "state", "mark");
	const draft = requestId(key);
	const last = requestId(id);
	const saw = Object.keys(seen).length ? seenOf(seen) : undefined;
	const talk = { ...access.scope, space: null, draft };
	await access.recheck();
	await sql.begin(async (tx) => {
		await lockTalk(tx, access, null);
		const head = await headOf(tx, talk);
		if (!head.discarded) {
			if (await busyIn(tx, talk)) throw new SpaceError("busy");
			if (head.id !== last) throw new SpaceError("changed");
			// A retry can replace a failure with a drawing or a question under the same id.
			const row = await turnOf(tx, talk, last);
			if (saw ? row?.kind !== "plan" || !isAs(row, saw) : row?.kind !== "say")
				throw new SpaceError("changed");
			await tx`UPDATE web_space_turns SET
				state = CASE WHEN state='open' THEN 'stopped' ELSE state END,
				body = (body - 'ready') || '{"discarded":true}'::jsonb ||
				CASE WHEN kind='say' OR coalesce(body #>> '{outcome,state}',state)='open'
					THEN '{"outcome":{"state":"stopped","why":null,"byOwner":true}}'::jsonb
					ELSE '{}'::jsonb END
				WHERE ${inTalk(tx, talk)}`;
		}
		await access.check(tx);
	});
	return draft;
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
		AND draft IS NOT NULL AND kind <> 'me' AND NOT body ? 'discarded' AND at > clock_timestamp()-interval '7 days'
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
