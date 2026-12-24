import type { SpaceRun } from "../../../src/api-types.ts";
import type { Press } from "../../../src/space/types.ts";
import { Icon } from "../../components/icons.tsx";
import { useSelector } from "../../lib/app-store.ts";
import { useConfig } from "../../lib/config.ts";
import { translate as t } from "../../lib/messages.ts";
import { coordinatorEnabled } from "../../lib/primary-chat.ts";
import { navigate } from "../../lib/router.ts";
import type { OpenSpace } from "../open-space.ts";
import { coordinatorRoom } from "../press.ts";
import { useSpace } from "../space-context.ts";
import { Dots, PressNote } from "./press-note.tsx";
import type { PartView } from "./registry.tsx";
import { CopyLine } from "./source-copy.tsx";

/** Presses the page does by itself, for anyone who reads it. */
const HERE: ReadonlySet<Press["do"]> = new Set(["set", "page"]);

function pressOf(space: OpenSpace, el: string): Press | undefined {
	for (const page of space.view?.def.pages ?? []) {
		const found = page.els[el]?.on?.press;
		if (found) return found;
	}
	return undefined;
}

export function ButtonPart(part: PartView<"Button">) {
	const { el, about, label, press } = part;
	const space = useSpace();
	const does = pressOf(space, el);
	const here = does !== undefined && HERE.has(does.do);
	// A person it is shared with presses nothing that acts for the owner.
	if (!here && !space.owner) return null;
	if (does?.do === "task") return <TaskButton {...part} knight={does.agent} />;
	if (does?.do === "ask") return <AskButton {...part} />;
	const refresh = does?.do === "refresh" ? does.source : undefined;
	const state = space.presses.of(el);
	const busy =
		state?.is === "busy" ||
		(refresh !== undefined && Boolean(space.sources[refresh]?.busy));
	return (
		<>
			<About icon="rooms" text={about} busy={busy} />
			{refresh !== undefined && !busy && space.sources[refresh]?.failed ? (
				<CopyLine source={refresh} />
			) : null}
			<PressNote el={el} />
			{state?.is === "lost" ? null : (
				<button
					type="button"
					className="secondary"
					disabled={!does || busy || (!here && Boolean(space.view?.archivedAt))}
					onClick={press}
				>
					{label}
				</button>
			)}
		</>
	);
}

function About({
	icon,
	name,
	text,
	busy = false,
}: {
	icon: "people" | "rooms";
	name?: string;
	text?: string | undefined;
	busy?: boolean;
}) {
	return (
		<div className="space-act">
			<Icon name={icon} size={20} />
			<p aria-live="polite">
				{name ? <b>{name}</b> : null}
				{text ? <span>{text}</span> : null}
			</p>
			{busy ? <Dots /> : null}
		</div>
	);
}

/** Says the button's words to the coordinator; the message is his own, and the room tells the rest. */
function AskButton({ about, label, press }: PartView<"Button">) {
	const space = useSpace();
	const config = useConfig();
	const room = useSelector(coordinatorRoom);
	return (
		<>
			<About icon="rooms" text={about} />
			<button
				type="button"
				className="secondary"
				disabled={
					!room ||
					!coordinatorEnabled(config) ||
					Boolean(space.view?.archivedAt)
				}
				onClick={press}
			>
				{label}
			</button>
		</>
	);
}

/** How the task of a button goes, in the words of who reads it. */
function told({ state, when }: SpaceRun): string {
	switch (state) {
		case "starting":
		case "running":
			return t("At work on it");
		case "waiting":
			return t("It waits for you.");
		case "stopped":
			return t("It stopped. Look at the task.");
		case "done":
			return t("Done. You asked on {when}.", { when });
		case "unstarted":
			return t("It has not started yet.");
	}
}

/** Starts a task with a knight, and follows it. */
function TaskButton({
	el,
	about,
	label,
	press,
	knight,
}: PartView<"Button"> & { knight: string }) {
	const space = useSpace();
	const name = space.view?.knights[knight];
	const state = space.presses.of(el);
	const run = space.view?.runs?.[el];
	const works = run?.state === "starting" || run?.state === "running";
	const busy = state?.is === "busy" || works;
	const text =
		state?.is === "busy" ? t("At work on it") : run ? told(run) : about;
	return (
		<>
			<About
				icon="people"
				name={name ?? t("This knight is gone.")}
				text={text}
				busy={busy}
			/>
			{run?.progress ? <p className="space-prose">{run.progress}</p> : null}
			<PressNote el={el} />
			<div className="space-two">
				{run ? (
					<button
						type="button"
						className="secondary"
						onClick={() => navigate("tasks", `task:${run.task}`)}
					>
						{t("Look at the task")}
					</button>
				) : null}
				{busy || run?.state === "waiting" || state?.is === "lost" ? null : (
					<button
						type="button"
						className="secondary"
						disabled={!name || Boolean(space.view?.archivedAt)}
						onClick={press}
					>
						{label}
					</button>
				)}
			</div>
		</>
	);
}
