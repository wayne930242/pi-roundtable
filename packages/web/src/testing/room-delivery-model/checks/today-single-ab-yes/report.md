# RoomDelivery

TLC reached 13 states and 14 steps. The chart draws 12 states and 13 arrows.

## HostDrained breaks
The shortest path has 5 steps:
0. Both readers subscribed
1. Check only B: Nothing published. A can read but has nothing. B awaits access
2. Publish the card: Card published. A can read but has nothing. B awaits access
3. Render the card for A: Card published. A awaits rendering. B awaits access
4. Publish the next message: Both published. A awaits rendering. B awaits access
5. Card ready for A: Both published. A has the card. B awaits access

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
