---
type: Added
packages: [core, webchat]
---
Plugins can limit the uploaded images the model sees with `TurnAttachmentOptions.modelImages` or web chat's `limits.modelImagesPerMessage` (0–4, default 4). At zero, the prompt still lists the files and tools can read them.

Web chat advertises `limits.clientCalls.maxArgsBytes` in `ready.clientCalls` and exports `DEFAULT_MAX_ARGS_BYTES` (16 KiB). Tools can read the dispatched browser call's id from `ClientCallResult.callId` on success or failure.
