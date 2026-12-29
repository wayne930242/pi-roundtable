---
type: Changed
packages: [web]
---
A message's menu says "Reply" instead of "Quote reply". It puts a card over the message box with the author and the first lines of the message, and leaves what was typed as it is. The sent message shows the card over its words; pressing it goes to the original, also when that is further back.

The app's `send` frame takes `replyTo`, the id of a message in the room, and a stored message carries `replyTo` with the author and the start of the text of the message replied to, or `gone`. The agent's turn quotes at most 4,000 characters of it, marked line by line and named as the words of a person, an agent or an untrusted outside source. In a group, the member replied to answers.
