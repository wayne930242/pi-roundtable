import { type ReactNode, useEffect, useRef } from "react";
import type { PlanTurn } from "../../../src/api-types.ts";
import { Icon } from "../../components/icons.tsx";
import { translate as t } from "../../lib/messages.ts";
import type { SpacesBook } from "../book.ts";
import { useFollow } from "../space-context.ts";
import { Drawing } from "./drawing.tsx";
import type { Talk } from "./talk.ts";
import {
	alsoTexts,
	dropsText,
	faultText,
	seenText,
	stepText,
	untouched,
	wentBackOne,
} from "./wording.ts";

interface PlanProps {
	book: SpacesBook;
	talk: Talk;
	turn: PlanTurn;
	/** He wants to say it otherwise. */
	onWords(): void;
}

/** One request and what comes of it: the drawing, his yes, the steps, and how it ended. */
export function PlanView({ book, talk, turn, onWords }: PlanProps) {
	const { state, will, drawing, why, live } = turn;
	const at = useRef<HTMLDivElement>(null);
	const pressed = useRef(false);
	// The button he pressed goes with the state it belonged to; what takes its place is next.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the state is what takes the button away
	useEffect(() => {
		if (!pressed.current) return;
		pressed.current = false;
		const lost =
			!document.activeElement || document.activeElement === document.body;
		if (lost)
			(
				at.current?.querySelector<HTMLElement>(".space-yes button") ??
				at.current
			)?.focus({ preventScroll: true });
	}, [state]);
	const press = (act: "build" | "stop") => {
		pressed.current = true;
		void talk.press(turn.id, act);
	};
	const busy = talk.pressing?.plan === turn.id;
	const note = talk.note?.plan === turn.id ? talk.note.text : "";
	const build = (label: string, main = true) =>
		turn.may === "build" && !talk.working ? (
			<button
				type="button"
				className={main ? undefined : "secondary"}
				disabled={busy}
				aria-busy={busy || undefined}
				onClick={() => press("build")}
			>
				{label}
			</button>
		) : null;
	const otherwise = (label: string) => (
		<button type="button" className="secondary" onClick={onWords}>
			{label}
		</button>
	);

	if (state === "thinking")
		return (
			<p className="space-thinking">
				{t("Thinking of a way")}
				<span className="typing" aria-hidden="true">
					<i />
					<i />
					<i />
				</span>
			</p>
		);
	if (state === "replaced")
		return (
			<p className="space-small">
				{why
					? faultText(why)
					: t("This drawing has been changed. See the one below.")}
			</p>
		);
	const name = book.talks.nameOf(talk);
	return (
		<div ref={at} tabIndex={-1} className="space-plan">
			{will ? (
				<>
					<p className="space-small">{t("Once it is done")}</p>
					<p className="space-will">{will}</p>
				</>
			) : null}
			{turn.drops.length ? (
				<p className="space-also" data-warn="">
					<Icon name="warning" size={16} />
					{dropsText(turn.drops)}
				</p>
			) : null}
			{alsoTexts(turn).map((text) => (
				<p key={text} className="space-also">
					<Icon name="tool" size={16} />
					{text}
				</p>
			))}
			{turn.seenBy.people.length ? (
				<p className="space-also">
					<Icon name="people" size={16} />
					{seenText(turn.seenBy)}
				</p>
			) : null}
			{drawing ? <Drawing drawing={drawing} here={turn.also.here} /> : null}
			{state === "open" ? (
				<Yes>
					{build(t("Build it like this"))}
					{otherwise(t("Change something"))}
				</Yes>
			) : null}
			{turn.steps.length && state !== "stopped" ? <Steps turn={turn} /> : null}
			{state === "building" ? (
				<div className="space-stop">
					<p>{t("It goes on when you leave this page.")}</p>
					{turn.may === "stop" ? (
						<button
							type="button"
							className="secondary"
							disabled={busy}
							aria-busy={busy || undefined}
							onClick={() => press("stop")}
						>
							{t("Do not build it")}
						</button>
					) : null}
				</div>
			) : null}
			{state === "stopped" ? (
				<End title={t("Stopped. Nothing was put up.")}>
					<p>{untouched(name)}</p>
					<Yes>
						{build(t("Build it after all"), false)}
						{otherwise(t("Change something"))}
					</Yes>
				</End>
			) : null}
			{state === "failed" ? (
				<End
					title={
						will ? t("It did not work out. Nothing was put up.") : undefined
					}
				>
					<p>
						{why ? faultText(why) : null} {will ? untouched(name) : null}
					</p>
					<Yes>
						{build(t("Try again"))}
						{otherwise(t("Another way"))}
					</Yes>
				</End>
			) : null}
			{state === "live" && live ? (
				<Live book={book} turn={turn} live={live} />
			) : null}
			<p className="space-told" role="status">
				{note}
			</p>
		</div>
	);
}

const Yes = ({ children }: { children: ReactNode }) => (
	<div className="space-yes">{children}</div>
);
const End = ({
	title,
	children,
}: {
	title: string | undefined;
	children: ReactNode;
}) => (
	<div className="space-end">
		{title ? <p className="space-will">{title}</p> : null}
		{children}
	</div>
);

/** The steps as the server has them, and which one it is at. */
function Steps({
	turn: { steps, step, state },
}: {
	turn: Pick<PlanTurn, "steps" | "step" | "state">;
}) {
	const at = step ? steps.indexOf(step) : -1;
	return (
		<ol className="space-steps">
			{steps.map((one, index) => {
				const is =
					state === "live" || index < at
						? "done"
						: index > at
							? "next"
							: state === "failed"
								? "failed"
								: "now";
				return (
					<li
						key={one}
						data-is={is}
						aria-current={is === "now" ? "step" : undefined}
					>
						<i>
							{is === "done" ? (
								<Icon name="check" size={18} />
							) : is === "failed" ? (
								<Icon name="warning" size={18} />
							) : is === "now" ? (
								<span className="space-spin" />
							) : null}
						</i>
						<span>{stepText(one)}</span>
						{is === "done" || is === "failed" ? (
							<span className="visually-hidden">
								{is === "done" ? t("done") : t("did not work")}
							</span>
						) : null}
					</li>
				);
			})}
		</ol>
	);
}

/** It is up: the way to it, and the way back for as long as no other version took its place. */
function Live({
	book,
	turn,
	live,
}: Pick<PlanProps, "book" | "turn"> & {
	live: NonNullable<PlanTurn["live"]>;
}) {
	const space = useFollow(book.space(live.space));
	const { before, version } = live;
	const current = space.view?.version === version;
	return (
		<div className="space-end">
			<p>
				{before === null
					? t(
							"{name} is ready and in use. Tell me when something should change.",
							{
								name: space.view?.name ?? "",
							},
						)
					: t("The new look is up. Tell me when something should change.")}
			</p>
			{current ? (
				<Yes>
					<button
						type="button"
						className="secondary"
						onClick={() => void book.talks.look(turn)}
					>
						{t("Have a look")}
					</button>
					{before === null ? null : (
						<button
							type="button"
							className="secondary"
							onClick={() =>
								void book.talks.back(live.space, before, version, wentBackOne())
							}
						>
							{t("Back to the version before")}
						</button>
					)}
				</Yes>
			) : null}
		</div>
	);
}
