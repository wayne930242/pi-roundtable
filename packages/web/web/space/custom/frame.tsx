import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { aboutToMove } from "../../../src/space/frame/hands.ts";
import {
	type EndReason,
	FRAME_PROPS,
	type HostedPart,
} from "../../../src/space/frame/host.ts";
import type { PageWindow } from "../../../src/space/frame/page.ts";
import type { FramePass } from "../../../src/space/frame/trial.ts";
import type { FrameChange } from "../../../src/space/frame/writes.ts";
import type { FrameData } from "../../../src/space/frame-protocol.ts";
import type { Kind } from "../../../src/space/types.ts";
import { useShown } from "../../lib/pane.ts";
import { draftKey } from "../kept-parts.ts";
import { bridge } from "./bridge.ts";
import { ChangeSheet, isOfKind } from "./change-sheet.tsx";
import type { CustomView } from "./custompart.tsx";
import { heightLimit, partMoved, watchPlace } from "./held-press.ts";
import { lookOf, watchLook } from "./look.ts";
import { watchSight } from "./sight.ts";
import type { PartWrites } from "./writes.ts";

export interface PartEnd {
	reason: EndReason;
	/** It had opened before. */
	opened: boolean;
	/** The field of the page it took the focus from. */
	back?: HTMLElement | undefined;
}
interface FrameOf {
	view: CustomView;
	pass: FramePass;
	can: { add: boolean; change: boolean };
	writes: PartWrites;
	height: number;
	onHeight(px: number): void;
	onFault(line: number | undefined): void;
	onEnd(end: PartEnd): void;
}

const dataOf = ({ space, reads }: CustomView): FrameData =>
	Object.fromEntries(
		reads.flatMap((query) => {
			const answer = space.answers[query];
			return answer ? [[query, answer]] : [];
		}),
	);

/**
 * The frame of a custom part, and the page's side of it for as long as both stand: another frame is
 * another one of these. The `<iframe>` is drawn once and never touched again: its box has the height.
 */
export function PartFrame(props: FrameOf) {
	const box = useRef<HTMLDivElement>(null);
	const frame = useRef<HTMLIFrameElement>(null);
	const part = useRef<HostedPart>(undefined);
	const given = useRef("");
	const latest = useRef(props);
	latest.current = props;
	const [question, setQuestion] = useState<{
		change: FrameChange;
		kind: Kind;
		answer(yes: boolean): void;
	}>();
	const { view, height } = props;
	const { space, el, code } = view;
	// Another version may rename the part: the page says so above it, and the frame stays as it is.
	const [title] = useState(view.title);

	// Before the document of the frame loads: the note comes first, in case that freezes the page.
	useLayoutEffect(() => {
		const element = frame.current;
		if (!element) return;
		const { loads } = bridge;
		const draft = draftKey(space.view?.def, el);
		const resize = heightLimit();
		let fault = false;
		loads.begin(space.id, el);
		let opened = false;
		let answer: ((yes: boolean) => void) | undefined;
		const left = watchLeft(element);
		const { can, pass, writes, view } = latest.current;
		const hosted = bridge.hostPart({
			pass,
			frame: element,
			page: window as unknown as PageWindow,
			adds: view.adds ?? [],
			changes: view.changes ?? [],
			start() {
				const data = dataOf(latest.current.view);
				given.current = JSON.stringify(data);
				const kept = space.kept.text(draft);
				return {
					data,
					look: lookOf(box.current ?? document.body),
					can,
					...(kept && { kept }),
				};
			},
			onReady() {
				opened = true;
				loads.opened(space.id, el);
			},
			onHeight(px) {
				if (px === latest.current.height || !resize()) return;
				if (box.current) partMoved(box.current);
				latest.current.onHeight(px);
			},
			onKeep: (text) => space.kept.keep(draft, text),
			onError: (_said, line) => {
				if (fault) return;
				fault = true;
				if (box.current && view.talks?.on && space.owner)
					partMoved(box.current);
				latest.current.onFault(line);
			},
			onEscape() {
				element
					.closest("dialog")
					?.dispatchEvent(new Event("cancel", { cancelable: true }));
			},
			onEnd(reason) {
				loads.calm(space.id, el);
				latest.current.onEnd({
					reason,
					opened,
					...(reason === "focus" && { back: left.field() }),
				});
			},
			confirm(change) {
				const kind = space.kind(change.kind);
				if (!isOfKind(change, kind)) return Promise.resolve(false);
				return new Promise((resolve) => {
					answer = (yes) => {
						answer = undefined;
						setQuestion(undefined);
						resolve(yes);
					};
					setQuestion({ change, kind, answer });
				});
			},
			write: writes.write,
			onAdded: writes.added,
		});
		part.current = hosted;
		return () => {
			hosted.close();
			left.stop();
			answer?.(false);
			loads.gone(space.id, el);
			part.current = undefined;
		};
	}, [space, el]);

	const { answers } = space;
	// biome-ignore lint/correctness/useExhaustiveDependencies: every reading brings new answers, and `reads` is of this frame
	useEffect(() => {
		const data = dataOf(latest.current.view);
		const text = JSON.stringify(data);
		if (!given.current || text === given.current) return;
		given.current = text;
		part.current?.data(data);
	}, [answers]);
	useEffect(
		() =>
			box.current
				? watchLook(box.current, (look) => part.current?.look(look))
				: undefined,
		[],
	);
	const shown = useShown();
	useEffect(() => {
		if (!box.current) return;
		if (shown)
			return watchSight(box.current, (seen) => part.current?.visible(seen));
		part.current?.visible(false);
	}, [shown]);
	// What arrives for the parts above moves this one, as another height of a frame does.
	useEffect(() => {
		const stop = space.subscribe(aboutToMove);
		return () => void stop();
	}, [space]);
	useLayoutEffect(
		() => (box.current ? watchPlace(box.current) : undefined),
		[],
	);

	return (
		<>
			<div ref={box} className="space-custom" style={{ height }}>
				<iframe
					ref={frame}
					{...FRAME_PROPS}
					src={`api/spaces/${space.id}/frame/${code}`}
					title={title}
				/>
			</div>
			{question ? (
				<ChangeSheet
					change={question.change}
					kind={question.kind}
					wording={view.wording}
					onAnswer={question.answer}
				/>
			) : null}
		</>
	);
}

/** How long after it left a field the focus can be told to have been taken from there. */
const TAKEN_MS = 2_000;
/** Notes from which field of the page the focus went into this very frame. */
function watchLeft(frame: HTMLIFrameElement) {
	let last: { field: HTMLElement; at: number } | undefined;
	const onLeave = ({ target }: FocusEvent) => {
		const at = performance.now();
		// Where it went is known a moment later.
		setTimeout(() => {
			if (document.activeElement === frame && target instanceof HTMLElement)
				last = { field: target, at };
		});
	};
	document.addEventListener("focusout", onLeave, true);
	return {
		field: () =>
			last && performance.now() - last.at < TAKEN_MS ? last.field : undefined,
		stop: () => document.removeEventListener("focusout", onLeave, true),
	};
}
