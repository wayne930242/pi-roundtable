import { translate as t } from "../lib/messages.ts";
import { toast } from "../lib/toast.ts";
import type { OpenSpace } from "./open-space.ts";

/** Words whose field a new version took away. They stay in view until he has done something with them. */
export function LeftStrip({ space }: { space: OpenSpace }) {
	return space.left().map(({ key, text, ask, letGo }) => (
		<LeftWords
			key={key}
			text={text}
			ask={ask}
			letGo={() => {
				letGo();
				space.told();
			}}
		/>
	));
}

export function LeftWords({
	text,
	ask,
	letGo,
}: {
	text: string;
	ask?: (() => void) | undefined;
	letGo(): void;
}) {
	return (
		<div className="space-strip space-left" role="status">
			<p>
				<b>{t("What you were writing is still here")}</b>
				<span>{text}</span>
				{ask ? t("Not sure whether it was saved.") : null}
			</p>
			{ask ? (
				<button type="button" className="secondary" onClick={ask}>
					{t("Ask again")}
				</button>
			) : null}
			<button
				type="button"
				className="secondary"
				onClick={() => void copy(text)}
			>
				{t("Copy")}
			</button>
			<button type="button" className="secondary" onClick={letGo}>
				{t("Throw away")}
			</button>
		</div>
	);
}

/** For a Space that is not shown now: that he wrote something in it, without telling what. */
export function HeldStrip({ space }: { space: OpenSpace }) {
	return space.held().length ? (
		<div className="space-strip" role="status">
			<p>
				<b>{t("What you were writing is still here")}</b>
			</p>
			<button
				type="button"
				className="secondary"
				onClick={() => space.letAllGo()}
			>
				{t("Throw away")}
			</button>
		</div>
	) : null;
}

async function copy(text: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		toast(t("Copied"));
	} catch {
		toast(t("Could not copy."), "danger");
	}
}
