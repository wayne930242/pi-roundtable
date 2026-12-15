---
type: Added
packages: [core]
---
`DiscordPoster.sayCard` accepts `silent` to suppress push and desktop notifications and `nonce` to deduplicate retries for a few minutes.
If the response is lost, `findDirectCard` can recover the bot's Components V2 card by its exact link button URL among the last 100 messages in a direct channel.
