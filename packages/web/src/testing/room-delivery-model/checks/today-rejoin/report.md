# RoomDelivery

TLC reached 11 states and 10 steps. The chart draws 8 states and 7 arrows.
The chart does not draw 2 steps that stay in one chart state.

## NoRevival breaks
The shortest path has 5 steps:
0. Subscribed
1. Publish the card: Card published
2. Render the card: Rendering the card
3. Unsubscribe: Unsubscribed
4. Subscribe again on the same socket: Subscribed again
5. Card ready: New subscription got the old card

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, HostOrder, DeskOrder, HostDrained, DeskDrained
