# ubi.fun subgraph (Arc mainnet, chain id 5042)

Indexes the protocol's core events: launches, swaps, and pool state from the
PositionManager hook, fair launch lifecycle, referrer accruals and claims, FeeEscrow
withdrawals (classified creator vs protocol), fee split manager deployments, holder
pool payouts, and OrderBook fills (limit orders and auto-buys). Deliberately NOT included: per-coin ERC20 Transfer indexing (holder
balances need one dynamic data source per coin and a far heavier sync; the REST API's
/holders endpoint serves them). Schema conventions are in
`schema.graphql`; the addresses and start block baked into `subgraph.yaml` come from
the protocol's canonical deploy artifact and match https://ubi.fun/docs/integrate/contracts.

The Graph's hosted network does not index Arc, so you run this on your own
`graph-node` against an Arc RPC. That is the supported deployment model.

## Self-hosting

1. Run a graph-node stack (graph-node + IPFS + Postgres). The official
   `docker-compose.yml` from [graphprotocol/graph-node](https://github.com/graphprotocol/graph-node/tree/master/docker)
   works unchanged except for one line: register Arc under the network name `arc`:

   ```yaml
   environment:
     ethereum: "arc:https://rpc.arc.io"
   ```

   Any Arc RPC works; a paid endpoint is strongly recommended for the initial sync
   (the free endpoints rate limit `eth_getLogs` bursts).

2. Build and deploy this package against your node:

   ```bash
   npm install
   npm run codegen
   npm run build
   npx graph create ubi-fun/arc --node http://localhost:8020
   npx graph deploy ubi-fun/arc --node http://localhost:8020 --ipfs http://localhost:5001 --version-label v0.1.0
   ```

3. Query at `http://localhost:8000/subgraphs/name/ubi-fun/arc`:

   ```graphql
   {
     coins(first: 5, orderBy: createdAt, orderDirection: desc) {
       id
       symbol
       creator
     }
     swaps(first: 5, orderBy: timestamp, orderDirection: desc) {
       coin { symbol }
       tokenAmount
       cashAmount
       trader
     }
   }
   ```

Sync starts at block 12226732 (the protocol deployment block); nothing of ours exists
before it. Amount conventions: USDC 6 decimals, coins 18 decimals, swap deltas from the
swapper's perspective (a buy has positive `tokenAmount`). A limit order or auto-buy fill
is sent by its filler, so its swap's `trader` is the order's owner, not the transaction's
sender; `orderFill` links the fill (order id, amounts, the filler's tip). To pair them, the
subgraph keeps a small `PendingSwap` row per swap transaction from the OrderBook's deploy
block on, which stays unless an order fill follows it: a little extra storage per swap.

If you would rather not run infrastructure, the REST API at https://api.ubi.fun is the
zero-setup alternative: https://ubi.fun/docs/integrate/api. The two surfaces overlap on
core market data but are not equivalent; the subgraph carries raw per-event referral
and claim history, the REST API adds holders, OHLCV candles, and USD-normalized fields.
