# RoomDelivery

TLC reached 11 states and 10 steps. The chart draws 8 states and 7 arrows.
The chart does not draw 2 steps that stay in one chart state.

## NoRevival breaks
The shortest path has 5 steps:
0. 已訂閱
1. 發卡片: 已發卡片
2. 準備卡片: 準備卡片中
3. 取消訂閱: 已取消訂閱
4. 同一連線重新訂閱: 已重新訂閱
5. 卡片準備完成: 新訂閱收到舊卡片

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, HostOrder, DeskOrder, HostDrained, DeskDrained
