import {
	Fragment,
	lazy,
	memo,
	type ReactNode,
	Suspense,
	useMemo,
} from "react";
import { useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { clock, dayKey, dayLabel } from "../lib/format.ts";
import { useLive } from "../lib/live.ts";
import type { TaskAgent } from "../lib/task-workspace.ts";
import { Icon } from "./icons.tsx";
import { TaskPortrait } from "./task-index.tsx";

const OwnerPicture = lazy(() =>
	import("./host-picture.tsx").then((m) => ({ default: m.HostPicture })),
);

/** A pause this long between two messages of one author shows the author again. */
const PAUSE_MS = 5 * 60_000;

/** One message of a conversation opened from the task column, whichever list it came from. */
export interface Turn {
	id: string;
	/**
	 * `mine` stands at the right; a `line` is the host's own and has no author; `notes` is what a
	 * knight did with the notebook, whose `body` is a row of its own.
	 */
	kind: "mine" | "other" | "line" | "notes";
	author: string;
	/** Whose portrait stands beside it. */
	agent?: TaskAgent;
	at?: string | undefined;
	body: ReactNode;
	/** The message a search or a link asked for. */
	hit?: boolean;
	/** It is on its way and not stored yet. */
	pending?: boolean;
}

const Row = memo(function Row({
	turn,
	header,
	zone,
}: {
	turn: Turn;
	header: boolean;
	zone: string;
}) {
	const me = useSelector((state) => state.principal);
	if (turn.kind === "line")
		return (
			<li className="line" data-mid={turn.id}>
				<Icon name="list" size={14} />
				{turn.body}
			</li>
		);
	const mine = turn.kind === "mine";
	return (
		<li
			className="message"
			data-mid={turn.id}
			data-mine={mine || undefined}
			data-header={header || undefined}
			data-hit={turn.hit || undefined}
			data-pending={turn.pending ? "sending" : undefined}
		>
			<span className="message-avatar">
				{header &&
					(turn.agent ? (
						<TaskPortrait agent={turn.agent} size={32} />
					) : (
						mine &&
						me && (
							<Suspense fallback={null}>
								<OwnerPicture picture={{ principal: me.id }} name={me.name} />
							</Suspense>
						)
					))}
			</span>
			<div className="message-main">
				{header && (
					<div className="message-meta">
						<strong>{turn.author}</strong>
						{turn.at && <time dateTime={turn.at}>{clock(turn.at, zone)}</time>}
					</div>
				)}
				<div className="bubble">{turn.body}</div>
			</div>
		</li>
	);
});

/** The messages as the coordinator's conversation draws them: a day above its first one, an author once. */
export function Turns({ turns }: { turns: readonly Turn[] }) {
	const { timeZone } = useConfig();
	const { now } = useLive();
	const rows = useMemo(() => {
		let before: Turn | undefined;
		let last: string | undefined;
		return turns.map((turn) => {
			if (turn.kind === "notes" && !turn.at)
				return { turn, header: false, day: undefined };
			const day = turn.at ? dayKey(turn.at, timeZone) : last;
			const starts = turn.at && day !== last;
			const pause =
				turn.at && before?.at
					? Date.parse(turn.at) - Date.parse(before.at) > PAUSE_MS
					: false;
			const header =
				starts ||
				pause ||
				before?.kind !== turn.kind ||
				before.author !== turn.author;
			last = day;
			before = turn;
			return {
				turn,
				header: !!header,
				day: starts && turn.at ? dayLabel(turn.at, now, timeZone) : undefined,
			};
		});
	}, [turns, timeZone, now]);
	return (
		<ol className="messages">
			{rows.flatMap(({ turn, header, day }) => [
				day && (
					<li key={`day:${turn.id}`} className="day" aria-hidden="true">
						<span>{day}</span>
					</li>
				),
				turn.kind === "notes" ? (
					<Fragment key={turn.id}>{turn.body}</Fragment>
				) : (
					<Row key={turn.id} turn={turn} header={header} zone={timeZone} />
				),
			])}
		</ol>
	);
}
