import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { aboutToMove } from "../../../src/space/frame/hands.ts";
import { Icon } from "../../components/icons.tsx";
import { installStyle } from "../../lib/lazy-style.ts";
import { translate as t } from "../../lib/messages.ts";
import { toast } from "../../lib/toast.ts";
import css from "../../styles/space-custom.css" with { type: "text" };
import type { Talks } from "../builder/talks.ts";
import type { Wording } from "../custom-place.tsx";
import { draftKey } from "../kept-parts.ts";
import type { OpenSpace } from "../open-space.ts";
import { ownerCopy } from "../owner-copy.ts";
import type { PartView } from "../parts/registry.tsx";
import { bridge } from "./bridge.ts";
import { endText, helpText } from "./ends.ts";
import { type PartEnd, PartFrame } from "./frame.tsx";
import { PartWrites } from "./writes.ts";

export type CustomView = PartView<"Custom"> & {
	space: OpenSpace;
	wording: Wording;
	/** His talks with the Builder. */
	talks: Talks | undefined;
	/** That its numbers could not be read. */
	note: ReactNode;
};
type Can = { add: boolean; change: boolean };

/** What the one who looks may do by the part. The server asks again. */
function canOf({ space, adds = [], changes = [] }: CustomView): Can {
	const open = !space.preview && !space.view?.archivedAt;
	return {
		add: open && adds.length > 0,
		change: open && space.owner && changes.length > 0,
	};
}

/**
 * A part whose code the Builder wrote, in a frame that nothing gets out of. It stands only in a
 * browser that has shown on this page that it holds one; `src/space/frame/README.md` is the contract.
 */
export default function CustomPart(view: CustomView) {
	installStyle("space-custom", css);
	const { space, el, title, code, adds, changes, height } = view;
	const [away, setAway] = useState(() => bridge.loads.stood(space.id, el));
	const can = canOf(view);
	return (
		<>
			<header className="space-part-head">
				<h2>{title}</h2>
			</header>
			{view.note}
			{away ? (
				<Shut view={view} height={height}>
					<p>
						{t(
							"The page stood still when this Space was open last, so this part was not opened.",
						)}
					</p>
					<div className="space-two">
						<button
							type="button"
							className="secondary"
							onClick={() => setAway(false)}
						>
							{t("Show this part")}
						</button>
					</div>
				</Shut>
			) : (
				<Tried
					// A frame has one document and one set of rights for its whole life.
					key={JSON.stringify([
						code,
						draftKey(space.view?.def, el),
						adds,
						changes,
						can,
					])}
					view={view}
					can={can}
				/>
			)}
		</>
	);
}

/** The part once this browser was tried, or what stands in its place. */
function Tried({ view, can }: { view: CustomView; can: Can }) {
	const { trial } = bridge;
	useSyncExternalStore(trial.subscribe, () => trial.revision);
	useEffect(() => bridge.trial.start(view.space.guest), [view.space.guest]);
	const { answer, tries, busy } = trial;
	const { height } = view;
	if (!answer)
		return <div className="space-custom" style={{ height }} aria-busy="true" />;
	if (answer.ok) return <Standing view={view} can={can} pass={answer.pass} />;
	const elsewhere = <p>{t("Open this in Chrome on a computer.")}</p>;
	if (answer.why === "open")
		return (
			<Shut view={view} height={height}>
				{elsewhere}
			</Shut>
		);
	return (
		<Shut view={view} height={height}>
			<p>{t("This could not be checked.")}</p>
			{tries > 1 ? elsewhere : null}
			<div className="space-two">
				<button
					type="button"
					className="secondary"
					disabled={busy}
					aria-busy={busy || undefined}
					onClick={() => void trial.again()}
				>
					{t("Try again")}
				</button>
			</div>
		</Shut>
	);
}

/** One frame after another in the same place: each that ended leaves why, and the way to the next. */
function Standing({
	view,
	can,
	pass,
}: {
	view: CustomView;
	can: Can;
	pass: Parameters<typeof PartFrame>[0]["pass"];
}) {
	const { space, title, wording } = view;
	const [writes] = useState(() => new PartWrites(space, wording));
	const [height, setHeight] = useState(view.height);
	const [round, setRound] = useState(0);
	const [end, setEnd] = useState<PartEnd>();
	/** The first mistake its code made: what follows mostly comes of it. */
	const [fault, setFault] = useState<{ line?: number | undefined }>();

	useLayoutEffect(() => {
		// The frame is out of the page by now.
		if (end?.back?.isConnected) end.back.focus({ preventScroll: true });
	}, [end]);

	const help = end
		? { ...fault, opened: end.opened }
		: fault && { ...fault, opened: true };
	const helper = help ? (
		<Helper view={view} text={helpText(title, help)} />
	) : null;
	if (end)
		return (
			<Shut view={view} height={height}>
				<Icon name="warning" size={26} />
				<p>
					<b>{endText(end.reason, end.opened)}</b> {t("Everything else works.")}
				</p>
				<div className="space-two">
					<button
						type="button"
						className="secondary"
						onClick={() => {
							setEnd(undefined);
							setFault(undefined);
							setRound(round + 1);
						}}
					>
						{end.opened ? t("Open it again") : t("Try again")}
					</button>
					{helper}
				</div>
			</Shut>
		);
	return (
		<>
			{/* Above the part: below it a press would be meant for what stood there before. */}
			{fault && helper ? (
				<div className="space-custom-fault" role="status">
					<p>{t("Something in this part went wrong.")}</p>
					{helper}
				</div>
			) : null}
			<PartFrame
				key={round}
				view={view}
				pass={pass}
				can={can}
				writes={writes}
				height={height}
				onHeight={setHeight}
				onFault={(line) => {
					aboutToMove();
					setFault((first) => first ?? { line });
				}}
				onEnd={setEnd}
			/>
		</>
	);
}

/** The place of a part that is not there, as high as it, with the words it kept. */
function Shut({
	view: { space, el },
	height,
	children,
}: {
	view: CustomView;
	height: number;
	children: ReactNode;
}) {
	const kept = space.kept.text(draftKey(space.view?.def, el));
	return (
		<div className="space-custom-shut" style={{ minHeight: height }}>
			{children}
			{kept ? (
				<div className="space-custom-kept">
					<p>
						<b>{t("What you were writing is still here")}</b>
						<span>{kept}</span>
					</p>
					<button
						type="button"
						className="secondary"
						onClick={() => void copy(kept)}
					>
						{t("Copy")}
					</button>
				</div>
			) : null}
		</div>
	);
}

/** For the owner, where there is a Builder: the page's words in its box, which he sends himself. */
function Helper({
	view: { space, talks },
	text,
}: {
	view: CustomView;
	text: string;
}) {
	if (!ownerCopy || !talks?.on || !space.owner) return null;
	return (
		<button
			type="button"
			className="secondary"
			onClick={() => {
				const talk = talks.of(space.id);
				talk.write([talk.text, text].filter(Boolean).join("\n"));
				talks.show(space.id);
			}}
		>
			{ownerCopy.ask()}
		</button>
	);
}

async function copy(text: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		toast(t("Copied"));
	} catch {
		toast(t("Could not copy."), "danger");
	}
}
