---
type: Changed
packages: [core]
---
Channel context images are on by default: `ChannelContextAttachmentOptions.images` defaults to 4 (it was 0), so a turn in an agent's channel now carries up to four of the newest images posted in the channel messages, after its own. A host turns this off with `discord.channelContext.attachments.images: 0`. A plugin that calls `DISCORD.channelContext` or `CHANNEL_CONTEXT.read` itself and drops `context.images` now downloads them for nothing: pass `attachments: { images: 0 }`, or build the turn with `turnAssembly`, which carries them. The sandbox's channel context still reads no images.
