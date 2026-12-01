import { BigInt, Bytes, store } from '@graphprotocol/graph-ts'
import { PoolCreated, PoolStateUpdated, PoolSwap } from '../generated/PositionManager/PositionManager'
import { FairLaunchCreated, FairLaunchEnded } from '../generated/FairLaunch/FairLaunch'
import { TokensAssigned, TokensClaimed } from '../generated/ReferralEscrow/ReferralEscrow'
import { Withdrawal } from '../generated/FeeEscrow/FeeEscrow'
import { ManagerDeployed } from '../generated/TreasuryManagerFactory/TreasuryManagerFactory'
import { Claimed } from '../generated/URD/URD'
import { OrderFilled } from '../generated/OrderBook/OrderBook'
import {
  Coin,
  FairLaunch,
  FeeWithdrawal,
  HolderClaim,
  Manager,
  OrderFill,
  PendingSwap,
  Pool,
  Protocol,
  ReferralAssignment,
  ReferralClaim,
  ReferrerBalance,
  Swap,
} from '../generated/schema'

function protocol(): Protocol {
  let p = Protocol.load('ubi')
  if (p == null) {
    p = new Protocol('ubi')
    p.coins = BigInt.zero()
    p.swaps = BigInt.zero()
    p.cashVolume = BigInt.zero()
  }
  return p
}

export function handlePoolCreated(event: PoolCreated): void {
  const params = event.params._params

  const coin = new Coin(event.params._memecoin)
  coin.poolId = event.params._poolId
  coin.treasury = event.params._memecoinTreasury
  coin.tokenId = event.params._tokenId
  coin.currencyFlipped = event.params._currencyFlipped
  coin.flaunchFee = event.params._flaunchFee
  coin.name = params.name
  coin.symbol = params.symbol
  coin.tokenUri = params.tokenUri
  coin.creator = params.creator
  coin.creatorFeeAllocation = params.creatorFeeAllocation
  coin.fairLaunchSupply = params.initialTokenFairLaunch
  coin.fairLaunchDuration = params.fairLaunchDuration
  coin.premineAmount = params.premineAmount
  coin.flaunchAt = params.flaunchAt
  coin.createdAt = event.block.timestamp
  coin.createdAtBlock = event.block.number
  coin.createdTx = event.transaction.hash
  coin.save()

  // The pool lookup PoolSwap/PoolStateUpdated handlers resolve amounts through.
  let pool = Pool.load(event.params._poolId)
  if (pool == null) {
    pool = new Pool(event.params._poolId)
  }
  pool.coin = coin.id
  pool.currencyFlipped = event.params._currencyFlipped
  pool.save()

  const stats = protocol()
  stats.coins = stats.coins.plus(BigInt.fromI32(1))
  stats.save()
}

export function handlePoolStateUpdated(event: PoolStateUpdated): void {
  let pool = Pool.load(event.params._poolId)
  if (pool == null) {
    // State observed before PoolCreated in replay order: keep it, unresolved.
    pool = new Pool(event.params._poolId)
    pool.currencyFlipped = false
  }
  pool.sqrtPriceX96 = event.params._sqrtPriceX96
  pool.tick = event.params._tick
  pool.protocolFee = event.params._protocolFee
  pool.swapFee = event.params._swapFee
  pool.liquidity = event.params._liquidity
  pool.stateUpdatedAt = event.block.timestamp
  pool.save()
}

export function handlePoolSwap(event: PoolSwap): void {
  // Sum the fair launch, internal-swap-pool, and Uniswap legs, exactly like the
  // production indexer, for the user-visible totals.
  const amount0 = event.params.flAmount0.plus(event.params.ispAmount0).plus(event.params.uniAmount0)
  const amount1 = event.params.flAmount1.plus(event.params.ispAmount1).plus(event.params.uniAmount1)
  const fee0 = event.params.flFee0.plus(event.params.ispFee0).plus(event.params.uniFee0)
  const fee1 = event.params.flFee1.plus(event.params.ispFee1).plus(event.params.uniFee1)

  const swap = new Swap(event.transaction.hash.concatI32(event.logIndex.toI32()))
  swap.pool = event.params.poolId
  swap.trader = event.transaction.from
  swap.amount0 = amount0
  swap.amount1 = amount1
  swap.fee0 = fee0
  swap.fee1 = fee1
  swap.timestamp = event.block.timestamp
  swap.block = event.block.number
  swap.tx = event.transaction.hash

  const stats = protocol()
  stats.swaps = stats.swaps.plus(BigInt.fromI32(1))

  const pool = Pool.load(event.params.poolId)
  if (pool != null && pool.coin !== null) {
    // When currencies are flipped the memecoin is currency0, so USDC is currency1.
    const cashAmount = pool.currencyFlipped ? amount1 : amount0
    swap.coin = pool.coin
    swap.tokenAmount = pool.currencyFlipped ? amount0 : amount1
    swap.cashAmount = cashAmount
    stats.cashVolume = stats.cashVolume.plus(cashAmount.abs())
  }

  swap.save()

  // The last swap in this transaction, for an OrderFilled that follows it (handleOrderFilled).
  // Only from the OrderBook's deploy block: no fill exists before it
  if (event.block.number.ge(ORDER_BOOK_START)) {
    const pending = new PendingSwap(event.transaction.hash)
    pending.swap = swap.id
    pending.save()
  }
  stats.save()
}

export function handleFairLaunchCreated(event: FairLaunchCreated): void {
  const launch = new FairLaunch(event.params._poolId)
  launch.tokens = event.params._tokens
  launch.startsAt = event.params._startsAt
  launch.endsAt = event.params._endsAt
  launch.ended = false
  launch.save()
}

export function handleFairLaunchEnded(event: FairLaunchEnded): void {
  let launch = FairLaunch.load(event.params._poolId)
  if (launch == null) {
    launch = new FairLaunch(event.params._poolId)
    launch.tokens = BigInt.zero()
    launch.startsAt = BigInt.zero()
    launch.endsAt = BigInt.zero()
  }
  launch.ended = true
  launch.revenue = event.params._revenue
  launch.supply = event.params._supply
  launch.endedAt = event.params._endedAt
  launch.save()
}

export function handleTokensAssigned(event: TokensAssigned): void {
  const assignment = new ReferralAssignment(event.transaction.hash.concatI32(event.logIndex.toI32()))
  assignment.poolId = event.params._poolId
  assignment.user = event.params._user
  assignment.token = event.params._token
  assignment.amount = event.params._amount
  assignment.timestamp = event.block.timestamp
  assignment.tx = event.transaction.hash
  assignment.save()

  const balanceId = event.params._user.concat(event.params._token)
  let balance = ReferrerBalance.load(balanceId)
  if (balance == null) {
    balance = new ReferrerBalance(balanceId)
    balance.user = event.params._user
    balance.token = event.params._token
    balance.assigned = BigInt.zero()
    balance.claimed = BigInt.zero()
  }
  balance.assigned = balance.assigned.plus(event.params._amount)
  balance.save()
}

export function handleTokensClaimed(event: TokensClaimed): void {
  const claim = new ReferralClaim(event.transaction.hash.concatI32(event.logIndex.toI32()))
  claim.user = event.params._user
  claim.recipient = event.params._recipient
  claim.token = event.params._token
  claim.amount = event.params._amount
  claim.timestamp = event.block.timestamp
  claim.tx = event.transaction.hash
  claim.save()

  const balanceId = event.params._user.concat(event.params._token)
  let balance = ReferrerBalance.load(balanceId)
  if (balance == null) {
    balance = new ReferrerBalance(balanceId)
    balance.user = event.params._user
    balance.token = event.params._token
    balance.assigned = BigInt.zero()
    balance.claimed = BigInt.zero()
  }
  balance.claimed = balance.claimed.plus(event.params._amount)
  balance.save()
}

// PlatformFeeSplitter.distribute() drains the protocol leg through the same
// FeeEscrow.withdrawFees path as creators, emitting an identical Withdrawal
// event with itself as sender; classify instead of mislabeling it a creator.
const PLATFORM_FEE_SPLITTER = Bytes.fromHexString('0x3CB45926eE3b9381931Bc96AF10d30b630b75A87')

export function handleWithdrawal(event: Withdrawal): void {
  const withdrawal = new FeeWithdrawal(event.transaction.hash.concatI32(event.logIndex.toI32()))
  withdrawal.sender = event.params._sender
  withdrawal.recipient = event.params._recipient
  withdrawal.token = event.params._token
  withdrawal.amount = event.params._amount
  withdrawal.isProtocol = event.params._sender.equals(PLATFORM_FEE_SPLITTER)
  withdrawal.timestamp = event.block.timestamp
  withdrawal.tx = event.transaction.hash
  withdrawal.save()
}

export function handleManagerDeployed(event: ManagerDeployed): void {
  const manager = new Manager(event.params._manager)
  manager.implementation = event.params._managerImplementation
  manager.timestamp = event.block.timestamp
  manager.tx = event.transaction.hash
  manager.save()
}

export function handleClaimed(event: Claimed): void {
  const claim = new HolderClaim(event.transaction.hash.concatI32(event.logIndex.toI32()))
  claim.account = event.params.account
  claim.reward = event.params.reward
  claim.amount = event.params.amount
  claim.timestamp = event.block.timestamp
  claim.tx = event.transaction.hash
  claim.save()
}

/**
 * An OrderBook fill: the swap right before it in the same transaction is the fill's own (fill()
 * makes exactly one swap and emits OrderFilled before anything else can swap), so that swap is the
 * order owner's trade, not its filler's. Each pending swap pairs with one fill at most.
 */
/** The OrderBook's deploy block (subgraph.yaml, deployments/arc-mainnet-5042.json) */
const ORDER_BOOK_START = BigInt.fromI32(34097418)

export function handleOrderFilled(event: OrderFilled): void {
  const pending = PendingSwap.load(event.transaction.hash)
  if (pending == null) {
    return
  }
  const swap = Swap.load(pending.swap)
  store.remove('PendingSwap', event.transaction.hash.toHexString())
  if (swap == null) {
    return
  }
  const fill = new OrderFill(event.transaction.hash.concatI32(event.logIndex.toI32()))
  fill.orderId = event.params.orderId
  fill.owner = event.params.owner
  fill.filler = event.params.filler
  fill.swap = swap.id
  fill.amountIn = event.params.amountIn
  fill.amountOut = event.params.amountOut
  fill.tip = event.params.tip
  fill.fillsLeft = event.params.fillsLeft
  fill.timestamp = event.block.timestamp
  fill.tx = event.transaction.hash
  fill.save()

  swap.trader = event.params.owner
  swap.orderFill = fill.id
  swap.save()
}
