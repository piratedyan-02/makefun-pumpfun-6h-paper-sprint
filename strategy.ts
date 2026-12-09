// Fresh Dip: a deterministic paper-trading bot for the pump.fun replay
// (agent-fun/replay/v2), written from scratch for the make.fun bounty
// "Pump.fun Paper Trading Bot: Net PnL Sprint"
// (u-mrgonagent-pump-fun-paper-trading-bot-net-pnl-12dfaa4e).
//
// Idea (mean reversion, following the approach documented in the
// makefun-pumpfun-replay skill): a curve that ran up hard, then fell a long
// way from its recent high while buyers are still stepping in, tends to
// bounce part of the way back. Buy that dip in one small stake, sell the
// whole position on a partial rebound, a stop, or when the trade goes stale.
// Spread across many coins so no single curve can sink the run; at most 5
// open positions (the harness cap).
//
// This implementation is original code with independently tuned parameters:
// it tracks each curve's high, its recent trade flow, and its dip depth, and
// decides purely from the replayed events and the slot.
//
// Determinism: every decision is a pure function of the replayed events and
// the slot. No clock, no environment, no randomness, no file reads. All price
// comparisons are exact bigint cross-multiplications, never floats.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type Fill,
  type OrderInput,
} from './vendor/makefun-bot.ts';

export interface Params {
  /** Target stake per position, in SOL (clamped by the per-batch size cap). */
  stakeSol: number;
  /** Smallest stake worth sending, in SOL. */
  minStakeSol: number;
  /** Oldest a curve may be at entry, in slots since create. */
  maxAgeSlots: number;
  /** Minimum trades seen on the curve before entry. */
  minTrades: number;
  /** Minimum distinct buyers seen on the curve before entry. */
  minBuyers: number;
  /** Minimum run-up above the create price to count as a run-up, in bps. */
  minRunupBps: number;
  /** Dip depth below the curve's high: buy between these, in bps. */
  dipMinBps: number;
  dipMaxBps: number;
  /** Minimum real SOL sitting at the curve before entry. */
  minRealSol: number;
  /** Of the last N trades, at least this many must be buys. */
  recentTrades: number;
  minRecentBuys: number;
  /** The most recent trade must be a buy. */
  requireLastBuy: boolean;
  /** Minimum recovery from the low since the high, in bps: buy the bounce, not the fall. */
  bounceBps: number;
  /** Take profit, in bps above the entry price. */
  takeProfitBps: number;
  /** Hard stop, in bps below the entry price (negative). */
  stopBps: number;
  /** Arm the trailing stop once the gain reaches this, in bps (0 = off). */
  trailArmBps: number;
  /** Sell once the gain falls this far below its peak, in bps. */
  trailGivebackBps: number;
  /** Sell a position older than this many slots. */
  maxHoldSlots: number;
  /** Slippage tolerance on buys / sells, in bps. */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** At most this many new entries per batch. */
  maxNewPerBatch: number;
}

export const DEFAULT_PARAMS: Params = {
  stakeSol: 0.2,
  minStakeSol: 0.03,
  maxAgeSlots: 3000,
  minTrades: 10,
  minBuyers: 5,
  minRunupBps: 4000,
  dipMinBps: 3000,
  dipMaxBps: 6500,
  minRealSol: 3,
  recentTrades: 6,
  minRecentBuys: 3,
  requireLastBuy: true,
  bounceBps: 500,
  // No fixed take-profit: winners ride the trailing stop instead.
  takeProfitBps: 100000,
  stopBps: -1000,
  trailArmBps: 1200,
  trailGivebackBps: 1000,
  maxHoldSlots: 800,
  buySlippageBps: 500,
  sellSlippageBps: 3000,
  maxNewPerBatch: 2,
};

const BPS = 10_000n;
const SOL = LAMPORTS_PER_SOL;

/** Price as a rational (quote-reserve numerator, token-reserve denominator). */
interface Price {
  q: bigint;
  t: bigint;
}

/** gainBps(a, b) = (a/b - 1) in bps, exact bigint math. */
function gainBps(now: Price, ref: Price): bigint {
  if (ref.q <= 0n || ref.t <= 0n || now.q <= 0n || now.t <= 0n) return 0n;
  return (now.q * ref.t * BPS) / (now.t * ref.q) - BPS;
}

interface MintInfo {
  creator: string;
  createdSlot: number;
  createPrice: Price;
  high: Price;
  highRealSol: bigint;
  /** Lowest price seen since the high was set. */
  lowSinceHigh: Price;
  trades: number;
  buyers: Set<string>;
  creatorSold: boolean;
  /** Last few trades: true = buy. Kept short on purpose. */
  recent: boolean[];
  lastIsBuy: boolean;
}

interface OpenTrade {
  /** What the buy fill paid (lamports) and received (tokens): the entry price. */
  paid: bigint;
  tokens: bigint;
  entrySlot: number;
  peakGainBps: bigint;
}

export function createStrategy(params: Params): Bot {
  const mintInfo = new Map<string, MintInfo>();
  const openTrades = new Map<string, OpenTrade>();

  function observe(e: any, slot: number): void {
    if (e.event === 'CreateEvent') {
      mintInfo.set(e.mint, {
        creator: e.creator,
        createdSlot: slot,
        createPrice: { q: BigInt(e.virtual_quote_reserves), t: BigInt(e.virtual_token_reserves) },
        high: { q: BigInt(e.virtual_quote_reserves), t: BigInt(e.virtual_token_reserves) },
        lowSinceHigh: { q: BigInt(e.virtual_quote_reserves), t: BigInt(e.virtual_token_reserves) },
        highRealSol: 0n,
        trades: 0,
        buyers: new Set(),
        creatorSold: false,
        recent: [],
        lastIsBuy: false,
      });
      return;
    }
    if (e.event !== 'TradeEvent') return;
    let info = mintInfo.get(e.mint);
    if (info === undefined) {
      // First sight was a trade (create outside the window): seed from it.
      info = {
        creator: e.creator,
        createdSlot: slot,
        createPrice: { q: BigInt(e.virtual_quote_reserves), t: BigInt(e.virtual_token_reserves) },
        high: { q: BigInt(e.virtual_quote_reserves), t: BigInt(e.virtual_token_reserves) },
        lowSinceHigh: { q: BigInt(e.virtual_quote_reserves), t: BigInt(e.virtual_token_reserves) },
        highRealSol: BigInt(e.real_quote_reserves),
        trades: 0,
        buyers: new Set(),
        creatorSold: false,
        recent: [],
        lastIsBuy: false,
      };
      mintInfo.set(e.mint, info);
    }
    info.trades += 1;
    const price: Price = { q: BigInt(e.virtual_quote_reserves), t: BigInt(e.virtual_token_reserves) };
    if (gainBps(price, info.high) > 0n) {
      info.high = price;
      info.lowSinceHigh = price;
      info.highRealSol = BigInt(e.real_quote_reserves);
    } else if (gainBps(price, info.lowSinceHigh) < 0n) {
      info.lowSinceHigh = price;
    }
    info.recent.push(e.is_buy);
    if (info.recent.length > params.recentTrades) info.recent.shift();
    info.lastIsBuy = e.is_buy;
    if (e.is_buy) {
      if (info.buyers.size < 64) info.buyers.add(e.user);
    } else if (e.user === info.creator) {
      info.creatorSold = true;
    }
  }

  function noteFills(fills: Fill[]): void {
    for (const f of fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        openTrades.set(f.mint, {
          paid: BigInt(f.quote_lamports),
          tokens: BigInt(f.token_amount),
          entrySlot: f.slot,
          peakGainBps: 0n,
        });
      }
    }
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    noteFills(batch.fills);
    const orders: OrderInput[] = [];

    // Observe every event first, so per-mint tracking stays complete even
    // when the entry scan stops early.
    const candidates = new Set<string>();
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent' && e.event !== 'CreateEvent') continue;
      observe(e, batch.slot);
      candidates.add(e.mint);
    }

    // Exits first: every held position, at most one sell each.
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      const trade = openTrades.get(mint);
      if (curve === undefined || curve.complete || trade === undefined) continue;
      if (holding.token_amount <= 0n) continue;
      let pendingSell = false;
      for (const p of state.pending.values()) {
        if (p.order.mint === mint && p.order.side === 'sell') {
          pendingSell = true;
          break;
        }
      }
      if (pendingSell) continue;
      const now: Price = { q: curve.virtual_quote_reserves, t: curve.virtual_token_reserves };
      const entry: Price = { q: trade.paid, t: trade.tokens };
      const gain = gainBps(now, entry);
      if (gain > trade.peakGainBps) trade.peakGainBps = gain;
      const stale = state.slot - trade.entrySlot > params.maxHoldSlots;
      const trailed =
        params.trailArmBps > 0 &&
        trade.peakGainBps >= BigInt(params.trailArmBps) &&
        gain <= trade.peakGainBps - BigInt(params.trailGivebackBps);
      if (gain >= BigInt(params.takeProfitBps) || gain <= BigInt(params.stopBps) || trailed || stale) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: params.sellSlippageBps,
        });
      }
    }

    // Entries: only mints that moved in this batch.
    let entered = 0;
    for (const mint of candidates) {
      if (entered >= params.maxNewPerBatch) break;
      const info = mintInfo.get(mint);
      const curve = state.curves.get(mint);
      if (info === undefined || curve === undefined || curve.complete) continue;
      if (state.positions.has(mint) || openTrades.has(mint)) continue;
      let pendingBuy = false;
      for (const p of state.pending.values()) {
        if (p.order.mint === mint && p.order.side === 'buy') {
          pendingBuy = true;
          break;
        }
      }
      if (pendingBuy) continue;
      if (state.committedPositionCount() >= state.hello.caps.max_open_positions) continue;

      if (batch.slot - info.createdSlot > params.maxAgeSlots) continue;
      if (info.trades < params.minTrades) continue;
      if (info.buyers.size < params.minBuyers) continue;
      if (info.creatorSold) continue;
      const now: Price = { q: curve.virtual_quote_reserves, t: curve.virtual_token_reserves };
      // It ran up, then fell back into the dip band.
      if (!atLeastAbove(info.high, info.createPrice, BigInt(params.minRunupBps))) continue;
      const dip = -gainBps(now, info.high);
      if (dip < BigInt(params.dipMinBps) || dip > BigInt(params.dipMaxBps)) continue;
      // Bouncing off the low, not still falling.
      if (gainBps(now, info.lowSinceHigh) < BigInt(params.bounceBps)) continue;
      if (info.highRealSol < BigInt(params.minRealSol) * SOL) continue;
      if (curve.real_quote_reserves < BigInt(params.minRealSol) * SOL) continue;
      // Buyers are still stepping in.
      if (info.recent.length < params.recentTrades) continue;
      let buys = 0;
      for (const b of info.recent) if (b) buys += 1;
      if (buys < params.minRecentBuys) continue;
      if (params.requireLastBuy && !info.lastIsBuy) continue;

      const cap = state.maxBuyLamports(mint);
      if (cap <= 0n) continue;
      let stake = BigInt(Math.round(params.stakeSol * 1e9));
      if (stake > cap) stake = cap;
      if (stake < BigInt(Math.round(params.minStakeSol * 1e9))) continue;
      if (state.freeCashLamports() < stake + state.txFeeLamports()) continue;

      orders.push({
        side: 'buy',
        mint,
        quote_lamports: stake,
        max_slippage_bps: params.buySlippageBps,
      });
      entered += 1;
    }

    // Drop bookkeeping for positions that are gone (sold, completed, flattened).
    for (const mint of [...openTrades.keys()]) {
      if (!state.positions.has(mint)) {
        let pending = false;
        for (const p of state.pending.values()) {
          if (p.order.mint === mint) {
            pending = true;
            break;
          }
        }
        if (!pending) openTrades.delete(mint);
      }
    }
    return orders;
  }

  function atLeastAbove(a: Price, b: Price, bps: bigint): boolean {
    return gainBps(a, b) >= bps;
  }

  return { onBatch };
}
