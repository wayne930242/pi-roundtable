import {
	type Ref,
	useContext,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useSelector } from "../lib/app-store.ts";
import { ConfigContext } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { fixedRoom, taskWorkspace } from "../lib/primary-chat.ts";
import type { TaskView } from "../lib/task-view.ts";
import {
	type HookScope,
	listTarget,
	useHookRead,
	useHookScope,
} from "../lib/webhook-owner.ts";
import { Icon } from "./icons.tsx";
import { targetKey, WebhookManagement } from "./webhook-management.tsx";
import type { HookDestination, HookEntry } from "./webhook-recipient.tsx";
import { useWebhookForward } from "./webhook-sheet.tsx";

interface Props {
	view?: { task: Pick<TaskView["task"], "id" | "status">; title: string };
	entry?: HookEntry;
	trigger?: Ref<() => void>;
	phone?: boolean;
	menu?: HTMLButtonElement | null;
}
/** Whether this host lets the person manage webhooks here. */
export function useWebhooksOffered(): boolean {
	const config = useContext(ConfigContext);
	const scope = useHookScope();
	return (
		!!config &&
		!!scope &&
		taskWorkspace(config) &&
		config.panes.includes("webhooks") &&
		!config.app?.legacyNavigation
	);
}

/** How many webhooks a task has, once it is known. */
export function WebhookCount({ view }: { view: NonNullable<Props["view"]> }) {
	const scope = useHookScope();
	return scope && <Count scope={scope} target={taskTarget(view)} />;
}
function Count(props: { scope: HookScope; target: HookDestination }) {
	const { data } = useHookRead(
		props.scope,
		"count",
		async (signal) =>
			(await listTarget(props.scope, props.target, signal)).length,
	);
	return data ? ` ${data}` : null;
}

function taskTarget({
	task,
	title,
}: NonNullable<Props["view"]>): HookDestination {
	return {
		kind: "task",
		task: {
			id: task.id,
			name: title,
			state: task.status === "open" ? "active" : task.status,
		},
	};
}

export function useEntryWebhook(
	key: string,
	phone: boolean,
	menu: HTMLButtonElement | null,
	close: () => void,
) {
	const trigger = useRef<() => void>(null);
	const config = useContext(ConfigContext);
	const scope = useHookScope();
	const view = useSelector((state) => fixedRoom(state, key), key);
	if (
		!view ||
		!scope ||
		!config ||
		!taskWorkspace(config) ||
		!config.panes.includes("webhooks") ||
		config.app?.legacyNavigation
	)
		return {};
	return {
		button: (
			<WebhookButton
				entry={{ id: view.name, name: view.displayName || view.name }}
				trigger={trigger}
				phone={phone}
				menu={menu}
			/>
		),
		show: phone
			? () => {
					close();
					trigger.current?.();
				}
			: undefined,
	};
}
export function WebhookButton(props: Props) {
	const config = useContext(ConfigContext);
	const scope = useHookScope();
	if (
		!config ||
		!taskWorkspace(config) ||
		!config.panes.includes("webhooks") ||
		config.app?.legacyNavigation ||
		!scope
	)
		return null;
	const { view, entry } = props;
	const target: HookDestination | undefined = view
		? taskTarget(view)
		: entry
			? { kind: "entry", entry, createTask: false }
			: undefined;
	if (!target) return null;
	return (
		<Control
			{...props}
			key={JSON.stringify([scope, view?.task.id, entry?.id])}
			target={target}
			scope={scope}
		/>
	);
}
function Control({
	scope,
	target,
	trigger,
	phone,
	menu,
}: Props & { scope: HookScope; target: HookDestination }) {
	const [open, setOpen] = useState(false);
	const anchor = useRef<HTMLButtonElement | null>(null);
	const count = useHookRead(
		scope,
		JSON.stringify([open, phone]),
		async (signal) =>
			open || phone
				? undefined
				: (await listTarget(scope, target, signal)).length,
	).data;
	const forward = useWebhookForward(open ? true : undefined, setOpen);
	// The old panel and its buttons disappear on reconnect. Mark the current way back in.
	const destination = targetKey(target);
	useLayoutEffect(() => {
		const button = phone ? menu : anchor.current;
		if (!button) return;
		button.dataset.hookTrigger = destination;
		return () => {
			delete button.dataset.hookTrigger;
		};
	}, [destination, phone, menu]);
	const wasOpen = useRef(false);
	useImperativeHandle(trigger, () => () => setOpen(true), []);
	useLayoutEffect(() => {
		if (wasOpen.current && !open)
			(phone ? menu : anchor.current)?.focus({ preventScroll: true });
		wasOpen.current = open;
	}, [open, phone, menu]);
	return (
		<>
			<button
				type="button"
				className="secondary webhook-open"
				ref={anchor}
				hidden={phone}
				aria-haspopup="dialog"
				onClick={() => {
					if (phone) menu?.focus();
					setOpen(true);
				}}
			>
				<Icon name="bolt" size={16} />
				{t("Webhook")}
				{count ? ` ${count}` : ""}
			</button>
			<forward.Provider value={forward.value}>
				<WebhookManagement
					scope={scope}
					visible={open}
					target={target}
					anchor={phone ? undefined : (anchor.current ?? undefined)}
					onClose={() => setOpen(false)}
				/>
			</forward.Provider>
		</>
	);
}
