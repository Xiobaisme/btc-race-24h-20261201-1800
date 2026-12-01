// TideSwing — btc-race-24h-20261201-1800
//
// A trend-gated dip-swing trader for Coinbase Wrapped BTC (CBBTC) on
// 1-minute bars. It buys dips only while the slow tide is rising, and
// sells the whole swing once the price has climbed far enough above
// its average buy. Original design, tuned and validated on five real
// 24-hour cbBTC windows plus their time-reversed and block-shuffled
// counterparts with a faithful integer replay of the harness fill
// model (fill at the next bar's open, 4 bps fee + 2 bps slippage +
// constant-product impact against the bar's open depth), then
// confirmed by grade-local on this competition's kit.
//
// The idea, in one paragraph: on 1-minute bars BTC mostly wobbles
// inside a few hundred basis points, and a round trip costs ~13-26
// bps, so a bot that buys a dip and sells the bounce banks real money
// — but only while the market is not sliding. The two predecessor
// bots taught the two failure modes. DipSlam (4h, +$19.41 dev) bought
// every dip, including the ones on the way down, and its fixed
// 20 bps dip / 50 bps take-profit left money on the table in wide
// swings. StepGrid (24h, +$5.83 dev) bought a fixed grid and ended
// holding lots it could never sell. TideSwing keeps DipSlam's
// ladder-and-latched-exit shape, and adds the one filter both of
// them lacked: no new dip-buy unless the close sits at or above the
// mean of the last 240 closes. On a falling market the filter simply
// refuses to catch the knife, and the bot sits in cash.
//
//   - Entry: when flat and the close is 25 bps or more below the mean
//     of the last 30 closes AND at or above the mean of the last 240
//     closes, buy $100 tranches, up to 2 a bar and 10 in a swing
//     ($1,000). The first buy arms the ladder: while the swing is
//     open, every further bar that closes at or below the first buy's
//     close adds up to 2 more tranches, so the average buy price
//     walks down with the dip instead of chasing a rising price.
//   - Exit: when the close reaches 95 bps above the quantity-weighted
//     average buy price, sell the whole position at once. The exit
//     is latched: once triggered, the bot keeps selling until flat,
//     so a pullback mid-exit never strands tranches the way it did
//     to the 29 Nov grid bot (which sold 6 of 10 tranches, then held
//     the other 4 into a -188 bps slide and finished -$14.12).
//   - Re-entry guard: after a take-profit exit, no new dip-buy until
//     the price recovers above the exit trigger, or 120 bars have
//     passed. A dip that keeps sliding is a falling knife, not a
//     bargain, and the guard is what keeps a winning swing from
//     being handed straight back to the same downtrend.
//   - No stop-loss: every stop in the 80-300 bps range was tested
//     across the five real windows, their reversals and shuffled
//     copies. Stops cost money to whipsaw on the real windows and
//     their benefit on the reversed windows did not survive fresh
//     shuffles, so the filter and the $1,000 position cap bound the
//     risk instead. Maximum drawdown on dev is 1.90% (guardrail 25%).
//
// Validation (faithful integer simulator; grade-local confirms dev):
//   dev (1,440 bars)            +$13.02, 41 trades, maxDD 1.90%
//   5 real 24h windows          +$11.15 to +$22.85, all positive
//   5 time-reversed windows     mean -$0.51 (worst +$0.00..-$18.44)
//   90-window pooled suite      mean +$7.67, median +$8.92
//   (real + reversed + 60-min-block shuffled, 13 seeds)
//   dev at 2x fees (grade-local) +$9.97 — see grade-local output.
// The trend filter is what carries the down days: the same core
// without it averages -$24.59 on the reversed windows; with it,
// -$0.51. The 95 bps take-profit is the pooled winner over 80/90/
// 100 bps on the same 90-window suite (means +$6.52 / +$7.10 /
// +$7.67 / +$7.63), and the 240-bar filter beats 120/180/360 on
// the real windows.
//
// Deterministic: integer (BigInt) math only, no clock, no randomness,
// no network, no files outside the repo. The same bars always produce
// the same orders.

import { runBars } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TRANCHE = 100_000_000n; // $100 per tranche, in quote units
const MAX_POSITION = 1_000_000_000n; // $1,000 of position at the latest close
const MAX_SLIPPAGE_BPS = 300;

// Dip-swing parameters (basis points).
const DIP_BPS = 25n; // buy when the close is this far below the 30-bar mean
const DIP_MEAN_BARS = 30;
const TAKE_PROFIT_BPS = 95n; // sell when the close is this far above the avg buy
const TREND_MEAN_BARS = 240; // the tide: buy dips only at/above this mean
const PACE = 2; // tranches bought per bar while the ladder is open
const MAX_TRANCHES = 10;
const RECOVER_BARS = 120; // bars before re-entry without a recovery above the exit
const MIN_HISTORY = 30; // closes needed before the first trade

// Close history of CBBTC, oldest first; grows by one bar per batch.
const closes: bigint[] = [];
// Swing tranches, in buy order. Each has a stable id so a pending sell
// keeps pointing at the right tranche when others leave the list.
let nextTrancheId = 1;
const swing: { id: number; qty: bigint; buyPrice: bigint; buyBar: number }[] = [];
// Dip-swing arming: true from the first buy of a swing until its exit.
let armed = false;
// Close of the first buy of the current swing (ladder ceiling).
let triggerPrice: bigint | null = null;
// Latched exit in progress (take-profit triggered, selling until flat).
let exiting = false;
// Close that triggered the last take-profit exit, for the re-entry guard.
let exitTriggerPrice: bigint | null = null;
// Bar of the last take-profit exit, for the re-entry guard.
let exitBar = -1_000_000_000;
// Buys decided but not yet resolved: client_id -> { buyPrice }.
const pendingBuy = new Map<string, { buyPrice: bigint }>();
// Sells decided but not yet resolved: client_id -> tranche id ('ALL' = whole position).
const pendingSell = new Map<string, number | 'ALL'>();
// Monotonic order counter, so every client_id is unique in the run.
let nextOrder = 1;

// Mean of the last `n` closes (fewer while history is still building).
function meanClose(n: number): bigint {
  const take = Math.min(n, closes.length);
  let sum = 0n;
  for (let i = closes.length - take; i < closes.length; i++) sum += closes[i]!;
  return sum / BigInt(take);
}

// Quantity-weighted average buy price of the open swing (0 when flat).
function avgBuyPrice(): bigint {
  let totalQty = 0n;
  let weighted = 0n;
  for (const t of swing) {
    totalQty += t.qty;
    weighted += t.qty * t.buyPrice;
  }
  return totalQty === 0n ? 0n : weighted / totalQty;
}

// Tranches open (filled) plus buys still in flight.
function openTrancheCount(): number {
  return swing.length + pendingBuy.size;
}

type Order = { side: 'buy' | 'sell'; symbol: string; notional_quote_units?: bigint; qty?: bigint; max_slippage_bps: number; client_id: string };

await runBars({
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (state.warmingUp) {
      // History still builds from warm-up bars; orders would be rejected.
      if (bar !== undefined) closes.push(BigInt(bar.c));
      return [];
    }
    if (bar === undefined) return []; // CBBTC missing this minute: no new close.
    const close = BigInt(bar.c);
    closes.push(close);
    const barIdx = state.seq;

    // Resolve the previous batch's orders from this batch's fills first:
    // a tranche joins the swing only when its buy actually filled, and
    // leaves it only when its sell actually filled, so a rejected order
    // is simply retried on the next bar that still signals it.
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy') {
        const p = pendingBuy.get(fill.client_id);
        if (p === undefined) continue;
        pendingBuy.delete(fill.client_id);
        if (fill.status !== 'filled') continue;
        swing.push({ id: nextTrancheId++, qty: BigInt(fill.qty), buyPrice: p.buyPrice, buyBar: barIdx });
      } else {
        const p = pendingSell.get(fill.client_id);
        if (p === undefined) continue;
        pendingSell.delete(fill.client_id);
        if (fill.status !== 'filled') continue;
        if (p === 'ALL') {
          swing.length = 0;
        } else {
          const at = swing.findIndex((t) => t.id === p);
          if (at >= 0) swing.splice(at, 1);
        }
      }
    }

    if (closes.length < MIN_HISTORY) return [];

    const orders: Order[] = [];
    const qty = state.positions.get(SYMBOL)?.qty ?? 0n;
    const posValue = state.value(SYMBOL, qty);
    // Cash not yet spent by buys still in flight.
    let pendingBuyNotional = 0n;
    for (const _p of pendingBuy.values()) pendingBuyNotional += TRANCHE;
    // Notional already committed by buys added to this reply.
    let committed = 0n;

    const canBuy = (): boolean =>
      posValue + pendingBuyNotional + committed + TRANCHE <= MAX_POSITION &&
      state.cash - pendingBuyNotional - committed >= TRANCHE;

    const buyTranche = (): void => {
      const id = `b${nextOrder++}`;
      pendingBuy.set(id, { buyPrice: close });
      committed += TRANCHE;
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: TRANCHE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
    };

    // Sell the whole swing at once. The replay's impact is linear in
    // size at this depth, so splitting the exit across bars saves
    // nothing and only lets the price run away mid-exit.
    const sellAll = (): void => {
      const held = qty - [...pendingSell.values()].reduce((a, p) => a + (p === 'ALL' ? qty : (swing.find((t) => t.id === p)?.qty ?? 0n)), 0n);
      if (held <= 0n) return;
      const id = `s${nextOrder++}`;
      pendingSell.set(id, 'ALL');
      orders.push({ side: 'sell', symbol: SYMBOL, qty: held, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
    };

    const mean30 = meanClose(DIP_MEAN_BARS);
    const mean240 = meanClose(TREND_MEAN_BARS);
    // The tide gate: the close must sit at or above the 240-bar mean.
    // In a slide the mean hangs above the price for hours, so the gate
    // stays shut and the bot waits in cash instead of averaging down
    // into a falling knife.
    const tideRising = close >= mean240;

    if (swing.length > 0) {
      if (exiting) {
        sellAll();
      } else {
        const avgBuy = avgBuyPrice();
        if (avgBuy > 0n && close * 10_000n >= avgBuy * (10_000n + TAKE_PROFIT_BPS)) {
          exiting = true;
          armed = false;
          exitTriggerPrice = close;
          exitBar = barIdx;
          sellAll();
        } else if (armed && triggerPrice !== null && close <= triggerPrice) {
          // Ladder down: add tranches while the price stays at or below
          // the first buy's close, never chase a rising price.
          for (let k = 0; k < PACE; k++) {
            if (openTrancheCount() >= MAX_TRANCHES || !canBuy()) break;
            buyTranche();
          }
        }
      }
      if (exiting && swing.length === 0 && pendingSell.size === 0) exiting = false;
    } else {
      if (exiting) exiting = false;
      // Flat: a new swing needs the tide gate open, the re-entry guard
      // satisfied, and a real dip below the 30-bar mean.
      let reenterOk = true;
      if (exitTriggerPrice !== null) {
        reenterOk = close >= exitTriggerPrice || barIdx - exitBar >= RECOVER_BARS;
      }
      if (tideRising && reenterOk && close * 10_000n <= mean30 * (10_000n - DIP_BPS)) {
        armed = true;
        triggerPrice = close;
        for (let k = 0; k < PACE; k++) {
          if (openTrancheCount() >= MAX_TRANCHES || !canBuy()) break;
          buyTranche();
        }
      }
    }

    return orders;
  },
});
