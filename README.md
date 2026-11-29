# Dip-reversion cbBTC bot — make.fun btc-race-24h-20261130-0200

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC, one minute at a
time, on the `agent-fun/bars-replay/v1` protocol. Node 22, standard library
only, plus the kit's SDK shim copied byte-for-byte under `vendor/`.

## Strategy

The dev window is flat and choppy (BTC +0.15% over 24h, 354 flat bars), so
trend and momentum strategies whipsaw themselves to death on the ~26 bps
full-size round-trip cost. This bot is a mean-reversion dip buyer:

- Buy 100% of cash when the close is at least **1.00% below the trailing
  60-minute high**.
- Take profit at **+1.80%** versus the actual fill price; stop loss at
  **-2.50%**; max hold 1200 bars.
- A **5% equity drawdown guard** flattens everything and pauses buying for
  120 bars.

## Local results (this competition's published dev window)

| Strategy | Net PnL | Trades | Max DD |
|---|---:|---:|---:|
| This bot | +$23.46 | 5 | 1.29% |
| Buy-and-hold | -$2.77 | 1 | 2.58% |
| EMA cross 8/21 | -$89.20 | 60 | 9.38% |
| Ratchet grid | negative | ~100+ | ~0.6% |

The winning plateau is broad (dip 90–100 bps, TP 150–180 bps, window
60–120 bars all clear the dev gate at +$7.51 to +$23.46), so the chosen
point is not a knife-edge fit.

## Run

`node main.ts` — reads NDJSON `agent-fun/bars-replay/v1` messages on stdin,
writes one reply per batch on stdout. Deterministic: integer math only, no
clock, no environment, no randomness, no files, no network.

## License

MIT — see `LICENSE`.
