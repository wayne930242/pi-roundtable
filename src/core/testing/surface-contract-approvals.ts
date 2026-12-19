import type { Approval, ApprovedBy } from "../interactions/prompts.ts";
import type { SurfaceCheck } from "./surface-contract.ts";
import {
	answeredOnlyByThem,
	approval,
	ContractBroken,
	expectThat,
	namedApproverAnswers,
	nextPrompt,
	scopeOf,
	seen,
	speakerOf,
	until,
} from "./surface-contract-support.ts";

export const APPROVAL_CHECKS: readonly SurfaceCheck[] = [
	{
		name: "an approval resolves as the person answers it, and closes",
		applies: (subject) =>
			subject.surface.prompts !== undefined && subject.answer !== undefined,
		run: async (running) => {
			const approved = await approval(running, true);
			expectThat(approved === "approved", `approving answered ${approved}`);
			const declined = await approval(running, false);
			expectThat(declined === "declined", `declining answered ${declined}`);
			await until(
				() => seen(running, "prompt_closed").length >= 2,
				"both approvals close",
			);
		},
	},
	{
		name: "a stopped turn's approval resolves cancelled and closes",
		applies: (subject) =>
			subject.surface.prompts !== undefined && subject.answer !== undefined,
		run: async (running) => {
			const { surface, channel } = running.subject;
			const prompts = surface.prompts?.(channel, scopeOf(running.subject));
			if (!prompts) throw new ContractBroken("the surface shows no prompts");
			const stop = new AbortController();
			const before = seen(running, "prompt").length;
			const result = prompts.confirm(
				"Approve?",
				"Send it.",
				stop.signal,
				speakerOf(running.subject).tier,
			);
			const id = await nextPrompt(running, before);
			stop.abort();
			const answer: Approval = await result;
			expectThat(answer === "cancelled", `a stopped turn answered ${answer}`);
			await until(
				() =>
					seen(running, "prompt_closed").some(
						(o) => o.kind === "prompt_closed" && o.id === id,
					),
				"the stopped approval closes",
			);
		},
	},
	{
		name: "an approval its plugin withdraws resolves cancelled and closes; one answered first stays answered",
		applies: (subject) =>
			subject.surface.prompts !== undefined && subject.answer !== undefined,
		run: async (running) => {
			const { surface, channel, answer } = running.subject;
			const prompts = surface.prompts?.(channel, scopeOf(running.subject));
			if (!prompts || !answer)
				throw new ContractBroken("the surface shows no prompts");
			const ask = (supersede: AbortSignal) =>
				prompts.confirm(
					"Approve?",
					"Send it.",
					undefined,
					speakerOf(running.subject).tier,
					undefined,
					undefined,
					{ supersede },
				);
			const closes = (id: string) =>
				seen(running, "prompt_closed").filter(
					(o) => o.kind === "prompt_closed" && o.id === id,
				).length;
			const withdrawn = new AbortController();
			let before = seen(running, "prompt").length;
			const first = ask(withdrawn.signal);
			const firstId = await nextPrompt(running, before);
			withdrawn.abort("replaced by a newer request");
			const result = await Promise.race([
				first,
				Bun.sleep(1000).then(() => "still open" as const),
			]);
			expectThat(
				result === "cancelled",
				`a withdrawn approval answered ${result}`,
			);
			await until(() => closes(firstId) > 0, "the withdrawn approval closes");
			// An answer to the closed approval changes nothing, as for any ended prompt.
			await answer(firstId, true).catch(() => undefined);
			expectThat(closes(firstId) === 1, "the withdrawn approval closed twice");
			// An approval answered before the withdrawal stays answered.
			const later = new AbortController();
			before = seen(running, "prompt").length;
			const second = ask(later.signal);
			const secondId = await nextPrompt(running, before);
			await answer(secondId, true);
			later.abort();
			const approved: Approval = await second;
			expectThat(
				approved === "approved",
				`an answered approval came back ${approved}`,
			);
			await Bun.sleep(20);
			expectThat(closes(secondId) === 1, "the answered approval closed twice");
			// A signal that is already aborted shows nothing.
			const gone = new AbortController();
			gone.abort();
			before = seen(running, "prompt").length;
			const none: Approval = await ask(gone.signal);
			expectThat(
				none === "cancelled",
				`an approval withdrawn before it opened came back ${none}`,
			);
			expectThat(
				seen(running, "prompt").length === before,
				"a withdrawn approval was shown",
			);
		},
	},
	{
		name: "another person cannot answer the person's approval",
		applies: (subject) =>
			subject.surface.prompts !== undefined &&
			subject.answer !== undefined &&
			subject.stranger !== undefined,
		run: (running) =>
			answeredOnlyByThem(running, running.subject.stranger, "shared"),
	},
	{
		name: "another principal cannot answer for the person in their private conversation, even an owner",
		applies: (subject) =>
			subject.surface.prompts !== undefined &&
			subject.answer !== undefined &&
			subject.owner !== undefined,
		run: (running) =>
			answeredOnlyByThem(running, running.subject.owner, "private"),
	},
	{
		name: "a speaker-only approval reports the person who pressed the button",
		applies: (subject) =>
			subject.surface.prompts !== undefined &&
			subject.answer !== undefined &&
			subject.speakerOnly === true,
		run: async (running) => {
			const { subject } = running;
			const { surface, channel, answer, privateOnly } = subject;
			const { principalId } = speakerOf(subject);
			const scope = scopeOf(subject, privateOnly ? "private" : "shared");
			const prompts = surface.prompts?.(channel, scope);
			if (!prompts || !answer)
				throw new ContractBroken("the surface shows no prompts");
			const before = seen(running, "prompt").length;
			let reported: ApprovedBy | undefined;
			const result = prompts
				.confirm(
					"Approve?",
					"Send it.",
					undefined,
					scope.tier,
					undefined,
					undefined,
					{
						speakerOnly: true,
						approvedBy: (by) => {
							reported = by;
						},
					},
				)
				.then((outcome) => ({ outcome, by: reported }));
			await answer(await nextPrompt(running, before), true);
			const { outcome, by } = await result;
			expectThat(
				outcome === "approved",
				`the person's answer came back ${outcome}`,
			);
			expectThat(
				by !== undefined,
				"the approval did not report who pressed through approvedBy",
			);
			expectThat(
				by?.principalId === principalId,
				`the approval reported ${by?.principalId}, not ${principalId}`,
			);
			expectThat(
				by?.auto === undefined,
				"the person's press was reported as automatic",
			);
		},
	},
	{
		name: "an approval that is the speaker's alone is not answered by an owner in a shared conversation",
		applies: (subject) =>
			subject.surface.prompts !== undefined &&
			subject.answer !== undefined &&
			subject.owner !== undefined &&
			subject.speakerOnly === true &&
			subject.privateOnly !== true,
		run: (running) =>
			answeredOnlyByThem(
				running,
				running.subject.owner,
				"shared",
				undefined,
				true,
			),
	},
	{
		name: "a named approver answers an approval instead of the person; the person and another person cannot",
		applies: (subject) =>
			subject.surface.prompts !== undefined &&
			subject.answer !== undefined &&
			subject.stranger !== undefined &&
			subject.approver !== undefined &&
			subject.privateOnly !== true,
		run: namedApproverAnswers,
	},
	{
		name: "a private conversation is answered by its person alone, whoever else a call names",
		applies: (subject) =>
			subject.surface.prompts !== undefined &&
			subject.answer !== undefined &&
			subject.approver !== undefined,
		run: (running) =>
			answeredOnlyByThem(running, running.subject.approver, "private", [
				speakerOf(running.subject).principalId,
				running.subject.approver?.principalId ?? "",
			]),
	},
	{
		name: "a private conversation's approval above the person's tier goes to no one: it comes back at once, unshown",
		applies: (subject) =>
			subject.surface.prompts !== undefined &&
			speakerOf(subject).tier !== "owner",
		run: async (running) => {
			const { surface, channel } = running.subject;
			const prompts = surface.prompts?.(
				channel,
				scopeOf(running.subject, "private"),
			);
			if (!prompts) throw new ContractBroken("the surface shows no prompts");
			const before = seen(running, "prompt").length;
			const answer = await Promise.race([
				prompts.confirm("Approve?", "Delete the notes.", undefined, "owner"),
				Bun.sleep(1000).then(() => "still open" as const),
			]);
			expectThat(
				// `expired` is what surfaces answered before `unavailable` existed.
				answer === "unavailable" || answer === "expired",
				`an approval no one may answer came back ${answer}`,
			);
			expectThat(
				seen(running, "prompt").length === before,
				"an approval no one may answer was shown",
			);
		},
	},
];
