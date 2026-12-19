# RoomDelivery

TLC reached 9 states and 8 steps. The chart draws 8 states and 7 arrows.
The chart does not draw 1 steps that stay in one chart state.

## HostDrained breaks
The shortest path has 3 steps:
0. Both readers subscribed
1. Check only B: Nothing published. A can read but has nothing. B awaits access
2. Publish the card: Card published. A can read but has nothing. B awaits access
3. Publish the next message: Both published. A can read but has nothing. B awaits access

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
