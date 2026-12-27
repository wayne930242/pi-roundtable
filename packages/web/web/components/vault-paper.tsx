import { type ReactNode, useEffect, useRef, useState } from "react";
import type { VaultView } from "../../src/vault/types.ts";
import { ApiFailure } from "../lib/api.ts";
import { translate as t } from "../lib/messages.ts";
import { putAway, save } from "../lib/pocket-actions.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { destination, stateLabel, usePrivateVisit } from "../lib/vault-note.ts";
import { useShown } from "../lib/visibility.ts";
import { Icon } from "./icons.tsx";
import { Standing } from "./pocket-knight.tsx";
import { Title } from "./pocket-sheet.tsx";
import { Sheet } from "./sheet.tsx";
import {
	Checks,
	offlineMessage,
	PaperTools,
	VaultForm,
	WriteSwitch,
} from "./vault-form.tsx";
import { VaultHistory } from "./vault-history.tsx";

interface Props {
	book: PocketBook;
	paper: Paper | undefined;
	back: ReactNode;
	leave(): void;
}
export function VaultEditor({ book, paper, back, leave }: Props) {
	const [replace, setReplace] = useState(false);
	const shown = useShown();
	if (!shown) return null;
	if (!paper?.vault || replace)
		return (
			<VaultForm
				book={book}
				paper={paper}
				back={
					replace ? (
						<button
							type="button"
							className="icon-button"
							aria-label={t("Back")}
							onClick={() => setReplace(false)}
						>
							<Icon name="back" />
						</button>
					) : (
						back
					)
				}
			/>
		);
	return (
		<Open
			book={book}
			paper={paper}
			vault={paper.vault}
			leave={leave}
			back={back}
			replace={() => setReplace(true)}
		/>
	);
}

function Open({
	book,
	paper,
	vault,
	leave,
	back,
	replace,
}: Props & { paper: Paper; vault: VaultView; replace(): void }) {
	const { id, title, color, archived, pinned } = paper;
	const { contentVersion, state } = vault;
	const [confirm, setConfirm] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [copied, setCopied] = useState(false);
	const [visible, setVisible] = useState<{ text: string; until: number }>();
	const [left, setLeft] = useState(30);
	const running = useRef(false);
	const value = useRef<HTMLDivElement>(null);
	const clear = () => {
		// A pagehide snapshot may be taken before React commits the next render.
		if (value.current) value.current.textContent = "";
		setVisible(undefined);
		setCopied(false);
	};
	const { offline, visit } = usePrivateVisit(clear);
	useEffect(() => {
		if (!visible) return;
		// The page disables animations for reduced motion. The clock still advances in whole seconds.
		const tick = setInterval(() => {
			const seconds = Math.ceil((visible.until - Date.now()) / 1000);
			if (seconds <= 0) setVisible(undefined);
			else setLeft(seconds);
		}, 250);
		return () => clearInterval(tick);
	}, [visible]);
	async function run(action: "show" | "copy" | "toggle" | "revoke") {
		const present = visit();
		if (running.current || offline || !present()) return;
		running.current = true;
		setBusy(true);
		setError("");
		setCopied(false);
		try {
			if (action === "show" || action === "copy") {
				const { content } = await book.server.ask<{ content: string }>(
					`pocket/${id}/vault/open`,
					{ method: "POST", body: { contentVersion } },
				);
				if (
					!present() ||
					book.paper(id)?.vault?.contentVersion !== contentVersion
				)
					return;
				if (action === "copy") {
					await navigator.clipboard.writeText(content);
					if (present()) setCopied(true);
				} else {
					setLeft(30);
					setVisible({ text: content, until: Date.now() + 30000 });
				}
			} else {
				clear();
				const { note, stale } = await book.server.change(
					`${id}/vault`,
					action === "toggle" ? "PATCH" : "DELETE",
					action === "toggle"
						? { contentVersion, write: !vault.write }
						: undefined,
				);
				book.takeVault(note);
				if (stale)
					setError(t("The note changed. Check it before trying again."));
			}
		} catch (error) {
			if (!present()) return;
			if (
				error instanceof ApiFailure &&
				(error.status === 409 || error.status === 423)
			) {
				clear();
				setError(t("The note changed. Check it before trying again."));
				void book.refresh([id]).catch(() => undefined);
			} else setError(t("Could not complete that Vault action. Try again."));
		} finally {
			running.current = false;
			setBusy(false);
		}
	}
	const ready = state === "ready";
	return (
		<section className="pocket-editor vault-editor" data-paper={color}>
			<header className="steady-head pocket-head">
				{back}
				<Standing paper={paper} />
				<button
					type="button"
					className="icon-button pocket-pinned"
					aria-label={pinned ? t("Unpin") : t("Pin")}
					data-on={pinned || undefined}
					onClick={() => save(book, id, { pinned: !pinned })}
				>
					<Icon name="pin" />
				</button>
				<button
					type="button"
					className="icon-button"
					aria-label={archived ? t("Restore") : t("Archive")}
					onClick={() => {
						if (archived) return book.restore(id);
						putAway(book, id);
						leave();
					}}
				>
					<Icon name={archived ? "refresh" : "archive"} />
				</button>
			</header>
			<div className="pocket-paper">
				<div className="pocket-text">
					<div className="vault-title">
						<Icon name="lock" />
						<Title book={book} id={id} title={title} done={() => {}} />
					</div>
					<p className="vault-destination">{destination(vault.host)}</p>
					{offline || error ? (
						<p role="alert">{offline ? offlineMessage() : error}</p>
					) : null}
					{ready ? (
						<>
							{visible ? (
								<>
									<div ref={value} className="vault-value">
										{visible.text}
									</div>
									<div
										className="vault-meter"
										role="progressbar"
										aria-valuemin={0}
										aria-valuemax={30}
										aria-valuenow={left}
										aria-label={t("Seconds before hiding")}
									>
										<span style={{ transform: `scaleX(${left / 30})` }} />
									</div>
									<small>
										{t("Hidden after 30 seconds or when you leave this page.")}
									</small>
								</>
							) : (
								<>
									<div className="vault-mask" aria-hidden="true">
										••••••••••••••••
									</div>
									<Checks
										value={{
											length: vault.length,
											lines: vault.lines,
											edge: vault.checks.includes("no-edge-space"),
											sendable: vault.checks.includes("sendable"),
										}}
									/>
								</>
							)}
							<div className="vault-actions">
								<button
									className="secondary"
									type="button"
									disabled={!visible && (busy || offline)}
									onClick={() => (visible ? clear() : run("show"))}
								>
									{visible ? t("Hide content") : t("Show content")}
								</button>
								<button
									className="secondary"
									type="button"
									disabled={busy || offline}
									onClick={() => run("copy")}
								>
									{copied ? t("Copied") : t("Copy")}
								</button>
								<button
									className="secondary"
									type="button"
									disabled={busy}
									onClick={replace}
								>
									{t("Replace content")}
								</button>
							</div>
							<WriteSwitch
								on={vault.write}
								busy={busy || offline}
								change={() => void run("toggle")}
							/>
						</>
					) : (
						<>
							<div className="vault-broken">
								<Icon name={state === "locked" ? "lock" : "prohibited"} />
								<div>
									<strong>{stateLabel(state)}</strong>
									<p>
										{state === "locked"
											? t(
													"The key file changed or was lost. Enter the content again.",
												)
											: state === "revoked"
												? t(
														"The content was deleted. Knights can no longer use it.",
													)
												: t(
														"Knights can no longer use it. Deletion will be retried at startup.",
													)}
									</p>
									{state !== "erasing" && (
										<button
											type="button"
											className="secondary vault-replace"
											onClick={replace}
										>
											{state === "locked"
												? t("Re-enter content")
												: t("Enter new content")}
										</button>
									)}
								</div>
							</div>
							{state !== "erasing" && (
								<small>
									{t("Originally {count} characters", { count: vault.length })}
								</small>
							)}
						</>
					)}
					<VaultHistory book={book} id={id} />
				</div>
			</div>
			<PaperTools
				color={color}
				choose={(one) => save(book, id, { color: one })}
			>
				{(ready || state === "locked") && (
					<button
						type="button"
						className="pocket-turn danger"
						disabled={busy || offline}
						onClick={() => {
							clear();
							setConfirm(true);
						}}
					>
						{t("Revoke")}
					</button>
				)}
			</PaperTools>
			{confirm && (
				<Sheet
					open
					title={t("Revoke “{title}”?", { title })}
					onClose={() => setConfirm(false)}
				>
					<div className="vault-confirm">
						<p>{t("Disable it now and delete its content.")}</p>
						<small>{t("This cannot undo:")}</small>
						<ul>
							<li>{t("Requests already sent")}</li>
							<li>{t("The key on the site. Revoke it there.")}</li>
							<li>{t("Earlier backups. They stay until they expire.")}</li>
						</ul>
						<div className="vault-actions">
							<button
								type="button"
								className="secondary"
								onClick={() => setConfirm(false)}
							>
								{t("Cancel")}
							</button>
							<button
								type="button"
								className="danger"
								onClick={() => {
									setConfirm(false);
									void run("revoke");
								}}
							>
								{t("Revoke")}
							</button>
						</div>
					</div>
				</Sheet>
			)}
		</section>
	);
}
