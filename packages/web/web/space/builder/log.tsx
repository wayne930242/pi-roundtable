import { useLayoutEffect, useRef } from "react";
import type { TalkTurn } from "../../../src/api-types.ts";
import { Icon } from "../../components/icons.tsx";
import { Failure } from "../../components/states.tsx";
import { translate as t } from "../../lib/messages.ts";
import type { SpacesBook } from "../book.ts";
import { useEnd } from "./end.ts";
import { Examples } from "./examples.tsx";
import { Face, requested } from "./knight.tsx";
import { PlanView } from "./plan.tsx";
import type { Talk } from "./talk.ts";

interface LogProps {
	book: SpacesBook;
	talk: Talk;
	onWords(): void;
}

/** What was said and what came of it. It stands at its end, where the newest is, unless he reads further up. */
export function TalkLog({ book, talk, onWords }: LogProps) {
	const { turns, state, acted } = talk;
	const ready = state === "ready" || turns.length > 0;
	const { scroll, inside, own } = useEnd(ready, acted);
	// What is read before the first row pushes the others down; they stay where he sees them.
	const below = useRef<number>(undefined);
	const first = turns[0]?.id;
	// biome-ignore lint/correctness/useExhaustiveDependencies: another first row is what pushes them
	useLayoutEffect(() => {
		const box = scroll.current;
		if (box && below.current !== undefined)
			box.scrollTop = box.scrollHeight - below.current;
		below.current = undefined;
	}, [first]);
	const readEarlier = async () => {
		const box = scroll.current;
		if (box) below.current = box.scrollHeight - box.scrollTop;
		await talk.readEarlier();
	};
	// The button he presses here goes once it has done its work, and the keyboard stays in the log.
	const stay = () => scroll.current?.focus({ preventScroll: true });
	return (
		<div
			ref={scroll}
			tabIndex={-1}
			className="steady-body space-log"
			onClickCapture={own}
		>
			<div ref={inside}>
				{talk.earlier ? (
					<button
						type="button"
						className="secondary"
						onClick={() => {
							stay();
							void readEarlier();
						}}
					>
						{t("What was said before")}
					</button>
				) : null}
				{turns.length ? (
					<ol className="space-turns">
						{turns.map((turn) => (
							<li
								key={turn.id}
								data-kind={
									turn.kind === "me" && turn.from ? "knight" : turn.kind
								}
							>
								<Turn book={book} talk={talk} turn={turn} onWords={onWords} />
							</li>
						))}
					</ol>
				) : state === "ready" ? (
					<div className="space-turns">
						<div>
							<p className="space-will">
								{talk.space === null
									? t("Say what you would like.")
									: t("Say what should be different.")}
							</p>
							<p className="space-small">
								{t("I draw it for you first, and build it once you say yes.")}
							</p>
						</div>
						{talk.space === null ? (
							<Examples talk={talk} onWords={onWords} />
						) : null}
					</div>
				) : state === "waiting" ? (
					<div className="space-turns" aria-busy="true">
						<span className="space-bone" />
					</div>
				) : (
					<div className="space-turns">
						<Failure message={t("What was said here could not be read.")} />
						<button
							type="button"
							className="secondary"
							onClick={() => {
								stay();
								void talk.load();
							}}
						>
							{t("Try again")}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}

function Turn({
	book,
	talk,
	turn,
	onWords,
}: LogProps & {
	turn: TalkTurn;
}) {
	const answer = useRef<HTMLDivElement>(null);
	if (turn.kind === "me" && turn.from)
		return (
			<>
				<p className="space-by">
					<Face from={turn.from} size={24} />
					{requested(turn.from)}
				</p>
				<p className="space-me">{turn.text}</p>
			</>
		);
	if (turn.kind === "me")
		return (
			<p className="space-me">
				<span className="visually-hidden">{t("You:")} </span>
				{turn.text}
			</p>
		);
	return (
		<div ref={answer} tabIndex={-1} className="space-answer">
			<p className="space-by">
				<Mark size={24} />
				{t("Helper")}
			</p>
			{turn.kind === "say" ? (
				<p className="space-prose">{turn.text}</p>
			) : (
				<PlanView
					book={book}
					talk={talk}
					turn={turn}
					onWords={onWords}
					onPress={() => answer.current?.focus({ preventScroll: true })}
				/>
			)}
		</div>
	);
}

/** The Helper's sign: a tool, for it is no knight. */
export const Mark = ({ size }: { size: number }) => (
	<span className="space-mark" style={{ width: size, height: size }}>
		<Icon name="tool" size={Math.round(size * 0.6)} />
	</span>
);
