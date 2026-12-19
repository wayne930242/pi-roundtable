# RoomDelivery

TLC reached 24 states and 25 steps. The chart draws 23 states and 24 arrows.

## HostOrder breaks
The shortest path has 5 steps:
0. Both readers subscribed
1. Check only B: Nothing published. A can read but has nothing. B awaits access
2. Publish the card: Card published. A can read but has nothing. B awaits access
3. Render the card for A: Card published. A awaits rendering. B awaits access
4. Publish the next message: Both published. A awaits rendering. B awaits access
5. Send the next message: Both published. A got the message first. B awaits access

## HostDrained breaks
The shortest path has 6 steps:
0. Both readers subscribed
1. Check only B: Nothing published. A can read but has nothing. B awaits access
2. Publish the card: Card published. A can read but has nothing. B awaits access
3. Render the card for A: Card published. A awaits rendering. B awaits access
4. Publish the next message: Both published. A awaits rendering. B awaits access
5. Send the next message: Both published. A got the message first. B awaits access
6. Card ready for A: Both published. A got the message before the card. B awaits access

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, DeskOrder, DeskDrained
