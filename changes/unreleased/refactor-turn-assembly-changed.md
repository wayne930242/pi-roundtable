---
type: Changed
packages: [core]
---
Channel context images are on by default: `ChannelContextAttachmentOptions.images` defaults to 4 (it was 0), so a turn in an agent's channel now carries up to four of the newest images posted in the channel messages, after its own. A host turns this off with `discord.channelContext.attachments.images: 0`. A plugin that calls `DISCORD.channelContext` or `CHANNEL_CONTEXT.read` itself and drops `context.images` now downloads them for nothing: pass `attachments: { images: 0 }`, or build the turn with `turnAssembly`, which carries them. The sandbox's channel context still reads no images.

`read_attachment` reads images: a stored PNG, JPEG, GIF or WebP (judged by its bytes) comes back as a text line and one image part, prepared (scaled down) as a turn's images are, instead of being refused. An upload a turn kept from the model (`modelImages: 0`) is still refused, and text and PDF files read as before. The sandbox worker's `read_attachment` reads its stored images the same way.
