import { translate as t } from "../lib/messages.ts";
import { toast } from "../lib/toast.ts";
import type { LeftWords } from "./left-words.ts";
import type { OpenSpace } from "./open-space.ts";

/** Words whose field a new version took away. They stay in view until he has done something with them. */
export function LeftStrip({ space }: { space: OpenSpace }) {
	return space.left().map((left) => (
		<div
			key={`${left.el}/${left.kind}/${left.field}`}
			className="space-strip space-left"
			role="status"
		>
			<p>
				<b>{t("What you were writing is still here.")}</b>
				<span>{left.text}</span>
			</p>
			<button
				type="button"
				className="secondary"
				onClick={() => void copy(left)}
			>
				{t("Copy")}
			</button>
			<button
				type="button"
				className="secondary"
				onClick={() => space.letGo(left)}
			>
				{t("Throw away")}
			</button>
		</div>
	));
}

async function copy({ text }: LeftWords): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		toast(t("Copied"));
	} catch {
		toast(t("Could not copy."), "danger");
	}
}
