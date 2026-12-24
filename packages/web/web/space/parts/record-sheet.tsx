import { type FormEvent, useState } from "react";
import type { SpaceRecord } from "../../../src/api-types.ts";
import type { Id, QueryRow } from "../../../src/space/types.ts";
import { Dialog } from "../../components/dialog.tsx";
import { composingKey } from "../../lib/ime.ts";
import { translate as t } from "../../lib/messages.ts";
import { useSpace } from "../space-context.ts";
import { liveFields, readTyped, type Typed, typedValue } from "../typed.ts";
import { faultsOf, refusalText } from "../wording.ts";
import type { Ask } from "../writes.ts";
import { Doubt } from "./doubt.tsx";
import { RecordFields } from "./record-fields.tsx";

/** A row that is a record, and not a day of a source. */
export type OwnRow = QueryRow & { kind: Id; version: number };

/** One record in a sheet: what it holds can be changed, or the whole of it removed. */
export function RecordSheet({
	row,
	open,
	close,
}: {
	row: OwnRow;
	open: boolean;
	close(): void;
}) {
	const space = useSpace();
	/** What it is now, once it turned out not to be what was opened. */
	const [current, setCurrent] = useState<SpaceRecord>();
	/** The fields he touched, and no other: only those are sent. */
	const [touched, setTouched] = useState<Typed>({});
	const [faults, setFaults] = useState<Readonly<Record<Id, string>>>({});
	const [said, setSaid] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [doubt, setDoubt] = useState<Ask>();
	const [signedOut, setSignedOut] = useState(false);
	const kind = space.view?.def.kinds.find(({ id }) => id === row.kind);
	if (!kind) return null;
	const now = current ?? row;
	const locked = busy || doubt !== undefined;
	const typed: Typed = {
		...Object.fromEntries(
			liveFields(kind).map(({ id }) => [id, typedValue(now.vals[id])]),
		),
		...touched,
	};

	async function run(ask: Ask) {
		setBusy(true);
		setSaid(undefined);
		setFaults({});
		const outcome = await space.send(ask);
		setBusy(false);
		setDoubt(outcome.is === "lost" ? ask : undefined);
		setSignedOut(outcome.is === "lost" && outcome.signedOut === true);
		if (outcome.is === "saved") {
			close();
			if (outcome.record.gone) space.removed(outcome.record);
		} else if (outcome.is === "refused") {
			if (outcome.current) setCurrent(outcome.current);
			if (kind) setFaults(faultsOf(kind, outcome.fields ?? {}));
			setSaid(refusalText(outcome));
		}
	}
	function save(event: FormEvent) {
		event.preventDefault();
		if (locked || !kind) return;
		const read = readTyped(kind, touched, now.vals);
		if ("fields" in read) return setFaults(faultsOf(kind, read.fields));
		if (!Object.keys(read.given).length) return close();
		void run(space.change(now, read.given));
	}
	return (
		<Dialog
			open={open}
			title={t("Change this record")}
			holdsWords={doubt !== undefined || Object.keys(touched).length > 0}
			onClose={close}
		>
			<form
				className="space-sheet"
				noValidate
				onSubmit={save}
				onKeyDown={(event) => {
					if (event.key === "Enter" && composingKey(event.nativeEvent))
						event.preventDefault();
				}}
			>
				<p className="space-small">
					{row.when}
					{row.by ? ` · ${t("Recorded by {name}", { name: row.by })}` : null}
				</p>
				<RecordFields
					kind={kind}
					prefix={`${space.id}-${row.id}`}
					typed={typed}
					faults={faults}
					locked={locked}
					write={(field, value) => {
						setTouched((was) => ({ ...was, [field]: value }));
						setFaults(({ [field]: _fault, ...others }) => others);
					}}
				/>
				{said ? (
					<p className="space-said" role="alert">
						{said}{" "}
						{current && !current.gone
							? t("It says {text} now. Save again to keep yours.", {
									text: current.text,
								})
							: null}
					</p>
				) : null}
				{doubt ? (
					<Doubt
						busy={busy}
						signedOut={signedOut}
						again={() => void run(doubt)}
						letGo={close}
					/>
				) : (
					<div className="space-ends">
						<button
							type="button"
							className="secondary space-danger"
							disabled={busy}
							onClick={() => void run(space.touch("remove", now))}
						>
							{t("Delete")}
						</button>
						<button type="submit" disabled={busy} aria-busy={busy || undefined}>
							{t("Save")}
						</button>
					</div>
				)}
			</form>
		</Dialog>
	);
}
