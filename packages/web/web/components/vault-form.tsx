import { type ReactNode, useId, useRef, useState } from "react";
import type { VaultDestination, VaultView } from "../../src/vault/types.ts";
import { ApiFailure } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { PAPERS, type PaperColor, paperName } from "../lib/pocket-actions.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { navigate } from "../lib/router.ts";
import {
	lineCount,
	type Shape,
	shape,
	unavailable,
	usePrivateVisit,
} from "../lib/vault-note.ts";
import { BareInput, BareTextArea } from "./bare-fields.tsx";
import { Icon } from "./icons.tsx";
import { Switch } from "./switch.tsx";

export function PaperTools({
	color,
	choose,
	children,
}: {
	color: PaperColor;
	choose(color: PaperColor): void;
	children?: ReactNode;
}) {
	return (
		<footer className="pocket-tools">
			{PAPERS.map((one) => (
				<button
					key={one}
					type="button"
					className="pocket-swatch"
					data-paper={one}
					aria-label={paperName(one)}
					aria-pressed={one === color}
					onClick={() => choose(one)}
				/>
			))}
			{children}
		</footer>
	);
}
export function WriteSwitch({
	on,
	busy,
	change,
}: {
	on: boolean;
	busy: boolean;
	change(next: boolean): void;
}) {
	const label = t("Allow adding or changing data on the site");
	return (
		<div className="vault-write">
			<div>
				{label}
				<small>
					{on ? t("You’ll be asked every time") : t("Read only for now")}
				</small>
			</div>
			<Switch checked={on} onChange={change} label={label} busy={busy} />
		</div>
	);
}
function Result({ good, children }: { good: boolean; children: ReactNode }) {
	return (
		<span data-bad={!good || undefined}>
			<Icon name={good ? "check" : "close"} size={16} />
			{children}
		</span>
	);
}
export function Checks({ value }: { value: Shape }) {
	return (
		<div className="vault-checks" role="status">
			<Result good={!value.tooLong}>
				{t("{count} characters", { count: value.length })}
			</Result>
			<Result good={value.lines === 1}>{lineCount(value.lines)}</Result>
			<Result good={value.edge}>
				{value.edge
					? t("No leading or trailing space")
					: value.leading
						? t("Leading space")
						: t("Trailing space")}
			</Result>
			{value.tooLong ? (
				<p>{t("Too long to save")}</p>
			) : value.sendable ? (
				<Result good>{t("Knights can use it")}</Result>
			) : (
				<p>
					{value.lines > 1
						? t("Knights can’t use it yet. Did you paste an extra line?")
						: t(
								"To use it, enter 8–4,096 printable ASCII characters without spaces at either end.",
							)}
				</p>
			)}
		</div>
	);
}
export const offlineMessage = () =>
	t("Offline. Vault content is not kept on this device.");
export function VaultForm({
	book,
	paper,
	back,
}: {
	book: PocketBook;
	paper: Paper | undefined;
	back: ReactNode;
}) {
	const vault = paper?.vault;
	const [id] = useState(() => paper?.id ?? crypto.randomUUID());
	const [color, setColor] = useState<PaperColor>(paper?.color ?? "sky");
	const [title, setTitle] = useState(paper?.title ?? "");
	const [host, setHost] = useState(vault?.host ?? "");
	const [place, setPlace] = useState<VaultView["place"]>(
		vault?.place ?? "bearer",
	);
	const [header, setHeader] = useState(vault?.header ?? "");
	const [write, setWrite] = useState(vault?.write ?? false);
	const field = useRef<HTMLTextAreaElement>(null);
	const [result, setResult] = useState<Shape>();
	const [shown, setShown] = useState(false);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const sending = useRef(false);
	const setup = useConfig().app?.vault;
	const clear = () => {
		if (field.current) field.current.value = "";
		setShown(false);
		setResult(undefined);
	};
	const { offline, visit } = usePrivateVisit(() => {
		clear();
		setTitle(paper?.title ?? "");
		setHost(vault?.host ?? "");
		setHeader(vault?.header ?? "");
		setPlace(vault?.place ?? "bearer");
		setWrite(vault?.write ?? false);
		setError("");
	});
	const reason = offline
		? offlineMessage()
		: unavailable(setup ?? { ready: false, reason: "not-set-up" });
	const name = useId();
	async function save() {
		const content = field.current?.value;
		if (!content || sending.current || reason || result?.tooLong) return;
		const present = visit();
		if (!present()) return;
		sending.current = true;
		setBusy(true);
		setError("");
		const destination: VaultDestination = {
			host: host.trim().toLowerCase() || null,
			place,
			header: place === "header" ? header.trim() : null,
			write,
		};
		try {
			const { note, stale } = await book.server.change(
				`${id}/vault`,
				vault ? "PATCH" : "PUT",
				{
					...destination,
					content,
					...(vault
						? { contentVersion: vault.contentVersion }
						: { title, color }),
				},
			);
			if (!stale || vault) book.takeVault(note);
			if (!present()) return;
			clear();
			if (stale) setError(t("The note changed. Check it before trying again."));
			else if (!vault) navigate("pocket", id);
		} catch (error) {
			if (!present()) return;
			if (!(error instanceof ApiFailure)) clear();
			setError(
				error instanceof ApiFailure
					? t("Could not save. Check the website, header and content.")
					: offlineMessage(),
			);
		} finally {
			sending.current = false;
			setBusy(false);
		}
	}
	return (
		<section className="pocket-editor vault-editor" data-paper={color}>
			<header className="steady-head pocket-head">
				{back}
				<span className="pocket-state">
					{vault ? t("Replace content") : t("A new Vault note")}
				</span>
			</header>
			<div className="pocket-paper">
				<div className="pocket-text">
					<div className="vault-title">
						<Icon name="lock" />
						{paper ? (
							paper.title
						) : (
							<BareInput
								className="pocket-field"
								autoComplete="off"
								spellCheck={false}
								placeholder={t("Title")}
								aria-label={t("Title")}
								value={title}
								onChange={(e) => setTitle(e.currentTarget.value)}
							/>
						)}
					</div>
					{reason ? (
						<p role="alert">{reason}</p>
					) : (
						<>
							<label className="vault-label" htmlFor={name}>
								{t("Vault content")}
							</label>
							<div
								className="vault-entry"
								data-masked={!shown || undefined}
								data-filled={!!result || undefined}
							>
								<BareTextArea
									ref={field}
									id={name}
									className="vault-content"
									rows={1}
									autoComplete="off"
									spellCheck={false}
									autoCorrect="off"
									autoCapitalize="off"
									disabled={busy}
									onInput={({ currentTarget }) => {
										setResult(
											currentTarget.value
												? shape(currentTarget.value)
												: undefined,
										);
										setError("");
									}}
								/>
								<button
									type="button"
									className="icon-button"
									aria-label={shown ? t("Hide content") : t("Show content")}
									aria-pressed={shown}
									onClick={() => setShown(!shown)}
								>
									<Icon name="eye" />
								</button>
							</div>
							{result && <Checks value={result} />}
							<label className="vault-label">
								{t("Website allowed to use it")}
								<BareInput
									className="vault-host"
									placeholder={t("Storage only, no website")}
									autoComplete="off"
									spellCheck={false}
									autoCapitalize="off"
									value={host}
									onChange={(e) => setHost(e.currentTarget.value)}
								/>
							</label>
							<div className="vault-label">{t("How to send the key")}</div>
							<div className="vault-choice">
								{(["bearer", "header"] as const).map((one) => (
									<button
										type="button"
										key={one}
										aria-pressed={place === one}
										onClick={() => setPlace(one)}
									>
										{one === "bearer"
											? t("Standard (Bearer)")
											: t("Named header")}
									</button>
								))}
							</div>
							{place === "header" && (
								<label className="vault-label">
									{t("Header name")}
									<BareInput
										className="vault-header"
										autoComplete="off"
										spellCheck={false}
										value={header}
										onChange={(e) => setHeader(e.currentTarget.value)}
									/>
								</label>
							)}
							<WriteSwitch busy={busy} on={write} change={setWrite} />
							{error && <p role="alert">{error}</p>}
						</>
					)}
				</div>
			</div>
			<PaperTools
				color={color}
				choose={(one) => {
					if (paper) book.edit(id, { color: one });
					setColor(one);
				}}
			>
				<button
					type="button"
					className="pocket-turn"
					disabled={
						!!reason ||
						busy ||
						!result ||
						result.tooLong ||
						(!paper && !title.trim()) ||
						(place === "header" && !header.trim())
					}
					onClick={save}
				>
					{t("Save")}
				</button>
			</PaperTools>
		</section>
	);
}
