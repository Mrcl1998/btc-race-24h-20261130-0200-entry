// Dip-reversion cbBTC bot for make.fun btc-race-24h-20261130-0200.
//
// Idea: the dev window is flat and choppy (BTC +0.15% over 24h, 354 flat
// bars), so trend and momentum strategies whipsaw themselves to death on
// the ~26 bps full-size round-trip cost. What pays here is mean reversion:
// buy the whole cash pile only when the close has fallen at least 1.00%
// below the trailing 60-minute high, then exit at +1.80% versus the actual
// fill price, or at -2.50% if the dip keeps falling. A 5% equity drawdown
// guard flattens everything and pauses buying for 120 bars, and a 1200-bar
// max hold cuts a position that never pays. Local replay on this
// competition's own dev window: +$23.46 net PnL, 5 trades, max drawdown
// 1.29% (buy-and-hold on the same window: -$2.77; EMA cross: -$89.20).
//
// Protocol: agent-fun/bars-replay/v1, one reply per batch, echoing seq.
// Decisions use only bars already received (no lookahead), integer math
// only, no clock, no environment, no randomness, no files, no network —
// so two executions on the same data produce byte-identical replies.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Strategy parameters (tuned on the published dev window only, inside a
// broad plateau: dip 90-100 bps, TP 150-180 bps, window 60-120 bars all
// clear the dev gate with $7.51-$23.46, so this point is not a knife edge).
const WINDOW_BARS = 60; // trailing-high lookback, in 1-minute bars
const DIP_BPS = 100n; // buy when close is >= 1.00% below trailing high
const TP_BPS = 180n; // take profit +1.80% versus the fill price
const SL_BPS = 250n; // stop loss -2.50% versus the fill price
const MAX_HOLD_BARS = 1200; // regime-change protection, never fires on dev
const DD_GUARD_BPS = 500n; // 5% equity drawdown guard
const DD_PAUSE_BARS = 120; // no new buys for 120 bars after a guard flatten
const MAX_SLIPPAGE_BPS = 300; // bounded, generous: expected fill move ~19 bps
const TOTAL_SCORED_BARS = 1440; // no orders on the last batch (after_end)
const MIN_NOTIONAL = 1_000_000n; // 1 USDC, the harness minimum
const BPS = 10_000n;

// Mutable per-run state, built only from bars and fills already received.
let highs: bigint[] = []; // last WINDOW_BARS highs, price-scale ints
let closes: bigint[] = []; // closes, kept only for the bar count
let entryPrice: bigint | null = null; // actual fill price of the open buy
let entryBar = -1; // bar count when the open buy filled
let peakEquity = 0n; // highest equity seen, quote units
let pauseUntilBar = -1; // no buys while closes.length < pauseUntilBar

function trailingHigh(): bigint {
  let hi = 0n;
  for (const h of highs) if (h > hi) hi = h;
  return hi;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // 1. Fold in this batch's bar, if CBBTC traded this minute.
    const bar = batch.bars.find((b) => b.symbol === SYMBOL)
      ?? (batch.bars.length === 1 ? batch.bars[0] : undefined);
    if (bar !== undefined) {
      highs.push(BigInt(bar.h));
      if (highs.length > WINDOW_BARS) highs.shift();
      closes.push(BigInt(bar.c));
    }
    const nBars = closes.length;
    const close = bar !== undefined ? BigInt(bar.c) : state.close(SYMBOL);

    // 2. Fold in this batch's fills: a filled buy fixes the entry price
    // (the price the pool actually gave us, slippage and impact included);
    // a filled sell clears it. Ignore the replay's own _flatten_ fills.
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL || fill.status !== 'filled') continue;
      if (fill.client_id.startsWith('_')) continue;
      if (fill.side === 'buy') {
        entryPrice = BigInt(fill.price);
        entryBar = nBars;
      } else {
        entryPrice = null;
        entryBar = -1;
      }
    }

    // 3. Track the equity peak for the drawdown guard.
    if (state.equity > peakEquity) peakEquity = state.equity;

    const pos = state.positions.get(SYMBOL);
    const qty = pos !== undefined ? pos.qty : 0n;
    const scoredSeq = state.seq - state.warmupBars;

    // 4. Drawdown guard: 5% off the peak flattens everything and pauses
    // buying for 120 bars. It never fires on the dev window (max DD 1.29%).
    if (peakEquity > 0n && state.equity * BPS <= (peakEquity * (BPS - DD_GUARD_BPS)) / 1n) {
      pauseUntilBar = nBars + DD_PAUSE_BARS;
      if (qty > 0n) {
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // 5. Holding: take profit, stop loss, or max-hold exit, all versus the
    // actual fill price. Otherwise hold and send nothing.
    if (qty > 0n) {
      let entry = entryPrice;
      if (entry === null && pos !== undefined && qty > 0n) {
        // Defensive fallback: derive the average fill price from the
        // position's cost (quote units, fees included). value = qty*price/1e7.
        entry = (pos.cost * 10_000_000n) / qty;
      }
      if (entry !== null && close !== null) {
        if (close * BPS >= (entry * (BPS + TP_BPS)) / 1n) {
          entryPrice = null;
          return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
        if (close * BPS <= (entry * (BPS - SL_BPS)) / 1n) {
          entryPrice = null;
          return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
        if (entryBar >= 0 && nBars - entryBar >= MAX_HOLD_BARS) {
          entryPrice = null;
          return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
      return [];
    }

    // 6. Flat: buy the dip, full size, only when every guard allows it.
    if (state.warmingUp) return [];
    if (nBars < WINDOW_BARS) return [];
    if (nBars < pauseUntilBar) return [];
    if (scoredSeq >= TOTAL_SCORED_BARS - 1) return [];
    if (state.cash < MIN_NOTIONAL) return [];
    if (close === null) return [];
    const hi = trailingHigh();
    if (hi === 0n) return [];
    if (close * BPS <= (hi * (BPS - DIP_BPS)) / 1n) {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
