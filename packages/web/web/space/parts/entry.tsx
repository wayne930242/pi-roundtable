import {
	createContext,
	type FormEvent,
	type ReactNode,
	useContext,
} from "react";
import { recordText } from "../../../src/space/answers.ts";
import { Segmented } from "../../components/segmented.tsx";
import { composingKey } from "../../lib/ime.ts";
import { translate as t } from "../../lib/messages.ts";
import type { OpenSpace } from "../open-space.ts";
import { useFollow, useSpace } from "../space-context.ts";
import { readTyped } from "../typed.ts";
import type { Words } from "../words.ts";
import { PartHead, time } from "./bits.tsx";
import { Doubt } from "./doubt.tsx";
import { RecordFields } from "./record-fields.tsx";
import type { PartView } from "./registry.tsx";

/** Sends the words, or asks about them again, and tells of the record that came of it. */
export async function record(
	space: OpenSpace,
	words: Words,
	kind?: string,
): Promise<void> {
	const saved = await (kind === undefined
		? words.askAgain()
		: words.save(kind));
	if (!saved) return;
	space.added(saved, kind === undefined);
}

export const EntrySignIn = createContext<ReactNode>(null);
export function EntryPart({ el, title, kinds }: PartView<"Entry">) {
	const signIn = useContext(EntrySignIn);
	const space = useSpace();
	const words = useFollow(space.words(el));
	const offered = kinds.flatMap((id) => space.kind(id) ?? []);
	const kind =
		space.kind(words.doubt?.kind ?? null) ??
		offered.find(({ id }) => id === words.kind) ??
		offered[0];
	const prefix = `${space.id}-${el}`;
	const archived = Boolean(space.view?.archivedAt);
	// Words whose answer was not known when the page closed are no longer on their way.
	const doubt = words.doubt !== undefined && !words.sending;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (signIn) return;
		if (space.preview) {
			const note = t("This is a preview. Nothing is recorded.");
			const read = kind && readTyped(kind, words.typed(kind.id));
			const text =
				kind && read && "vals" in read && recordText(kind, read.vals, { time });
			space.done(text ? `${note} ${text}` : note);
		} else if (kind && !archived) void record(space, words, kind.id);
	};
	return (
		<>
			<PartHead title={title} />
			{offered.length > 1 ? (
				<fieldset className="space-locks" disabled={words.locked}>
					<Segmented
						legend={t("What to record")}
						name={`${prefix}-kind`}
						value={kind?.id}
						options={offered.map(({ id, name }) => ({
							value: id,
							label: name,
						}))}
						onChange={(id) => words.choose(id)}
					/>
				</fieldset>
			) : null}
			{kind ? (
				<form
					noValidate
					onSubmit={submit}
					onKeyDown={(event) => {
						// Safari would send the form with the Enter that ends a composition.
						if (event.key === "Enter" && composingKey(event.nativeEvent))
							event.preventDefault();
					}}
				>
					<RecordFields
						key={kind.id}
						kind={kind}
						prefix={prefix}
						typed={words.typed(kind.id)}
						faults={words.faults}
						locked={words.locked}
						write={(field, value) => words.write(kind.id, field, value)}
					/>
					{words.said ? (
						<p className="space-said" role="alert">
							{words.said}
						</p>
					) : null}
					{signIn ??
						(doubt ? (
							<Doubt
								busy={words.busy}
								signedOut={words.signedOut}
								again={() => void record(space, words)}
								letGo={() => words.letGo()}
							/>
						) : (
							<div className="space-go">
								{space.view?.by ? (
									<p className="space-small">
										{t("Once it is recorded, only {name} can change it.", {
											name: space.view.by,
										})}
									</p>
								) : null}
								<button
									type="submit"
									disabled={words.busy || archived}
									aria-busy={words.busy || undefined}
								>
									{t("Save it")}
								</button>
							</div>
						))}
				</form>
			) : (
				<p className="space-small">{t("Nothing can be recorded here now.")}</p>
			)}
		</>
	);
}
