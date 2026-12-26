import { type ReactNode, useId } from "react";
import type { PlanTurn } from "../../../src/api-types.ts";
import { Icon } from "../../components/icons.tsx";
import { plural, translate as t } from "../../lib/messages.ts";
import type { SpacesBook } from "../book.ts";
import { useFollow } from "../space-context.ts";
import { Drawing, foldedOf } from "./drawing.tsx";
import type { Talk } from "./talk.ts";
import {
	alsoTexts,
	dropsText,
	elsewhereText,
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
	discard?: ReactNode;
	/** He wants to say it otherwise. */
	onWords(): void;
	/** He pressed something here. What he pressed can go, so the keyboard does not stay on it. */
	onPress(): void;
}

/** One request and what comes of it: the drawing, his yes, the steps, and how it ended. */
export function PlanView({
	book,
	talk,
	turn,
	onWords,
	onPress,
	discard,
}: PlanProps) {
	const { state, will, drawing, why, live } = turn;
	const [more, only, reason] = [useId(), useId(), useId()];
	const press = (act: "build" | "stop") => {
		onPress();
		void talk.press(turn.id, act, turn);
	};
	const busy = talk.pressing?.plan === turn.id;
	const buildable = turn.may === "build" && !talk.working;
	const folded =
		buildable && drawing && !turn.waiting
			? foldedOf(turn.also.here, turn.also.disclosures)
			: 0;
	const parts = (buildable && turn.custom?.parts) || [];
	const about = [
		folded && more,
		parts.length && only,
		turn.waiting && reason,
	].filter(Boolean);
	const note = talk.note?.plan === turn.id ? talk.note.text : "";
	const build = (label: string, main = true) =>
		buildable ? (
			<button
				type="button"
				className={main ? undefined : "secondary"}
				disabled={busy}
				aria-busy={busy || undefined}
				aria-describedby={about.join(" ") || undefined}
				onClick={() => press("build")}
			>
				{label}
			</button>
		) : null;
	// Not all that is told is in view, and he knows it before he presses.
	const above = (
		<>
			{folded ? (
				<p id={more} className="space-more">
					{plural(
						folded,
						"{count} more change is told above",
						"{count} more changes are told above",
					)}
				</p>
			) : null}
			{parts.length ? (
				<p id={only} className="space-more">
					{elsewhereText(parts)}
				</p>
			) : null}
		</>
	);
	const otherwise = (label: string) => (
		<>
			<button type="button" className="secondary" onClick={onWords}>
				{label}
			</button>
			{discard}
		</>
	);

	const stop =
		turn.may === "stop" ? (
			<button
				type="button"
				className="secondary"
				disabled={busy}
				aria-busy={busy || undefined}
				onClick={() => press("stop")}
			>
				{t("Do not build it")}
			</button>
		) : null;
	if (state === "thinking")
		return (
			<div className="space-plan">
				<p className="space-thinking">
					{t("Thinking of a way")}
					<span className="typing" aria-hidden="true">
						<i />
						<i />
						<i />
					</span>
				</p>
				{stop ? (
					<div className="space-stop">
						<p role="status">{note}</p>
						{stop}
					</div>
				) : null}
			</div>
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
		<div className="space-plan">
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
			{drawing ? (
				<Drawing
					drawing={drawing}
					here={turn.also.here}
					disclosures={
						turn.waiting ? turn.also.here.length : turn.also.disclosures
					}
				/>
			) : null}
			{drawing && turn.custom?.drawn ? (
				<p className="space-small">
					{t("The dashed part is only a rough sketch.")}
				</p>
			) : null}
			{state === "open" ? (
				<Yes>
					{why === "changed" ? <p>{faultText(why)}</p> : null}
					{above}
					{turn.waiting ? (
						<p id={reason} className="space-reason">
							{turn.waiting === "readers"
								? t(
										"Others can see this, so I’ll wait for your press before putting it up.",
									)
								: t(
										"This button speaks in your name, so I’ll wait for your press before building it.",
									)}
						</p>
					) : null}
					{build(t("Build it like this"))}
					{otherwise(t("Change something"))}
				</Yes>
			) : null}
			{turn.steps.length && state !== "stopped" ? <Steps turn={turn} /> : null}
			{state === "building" ? (
				<div className="space-stop">
					<p>{t("It goes on when you leave this page.")}</p>
					{stop}
				</div>
			) : null}
			{state === "stopped" ? (
				<End title={t("Stopped. Nothing was put up.")}>
					<p>{untouched(name)}</p>
					<Yes>
						{above}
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
						{above}
						{build(t("Try again"))}
						{otherwise(t("Another way"))}
					</Yes>
				</End>
			) : null}
			{state === "live" && live ? (
				<Live book={book} turn={turn} live={live} onPress={onPress} />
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
	onPress,
}: Pick<PlanProps, "book" | "turn" | "onPress"> & {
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
			{current &&
				live.undoDisclosure?.map((what) => (
					<p key={what}>{t("If you undo this: {what}", { what })}</p>
				))}
			{current ? (
				<Yes>
					<button
						type="button"
						className="secondary"
						onClick={() => {
							onPress();
							void book.talks.look(turn);
						}}
					>
						{t("Have a look")}
					</button>
					{before === null ? null : (
						<button
							type="button"
							className="secondary"
							onClick={() => {
								onPress();
								void book.talks.back(
									live.space,
									before,
									version,
									wentBackOne(),
									live.undoMark,
								);
							}}
						>
							{t("Back to the version before")}
						</button>
					)}
				</Yes>
			) : null}
		</div>
	);
}
