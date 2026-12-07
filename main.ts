const UNIT = 10n ** 12n;
const MA_LEN = 32;
const ENTER_ABOVE = 0.008;
const ENTER_RET = 0.015;
const EXIT_BELOW = 0.008;
const EXIT_RET = 0.008;
const CONFIRM = 8;
const REENTRY_COOLDOWN = 24;
const WEIGHT_PCT = 25n;
const MAX_INVESTED = 90n;
const BRAKE_DD = 3n;
const BRAKE_COOLDOWN = 48;
const FALLBACK_STEP = 192;
const RING_SIZE = MA_LEN + 8;

type Asset = 'ETH' | 'SOL' | 'RAY';
type Candle = { asset: Asset; t: number; open: bigint; close: bigint };
type PendingOrder = { side: 'buy' | 'sell'; amount: bigint; step: number };
type AssetState = {
  qty: bigint;
  close: bigint;
  closes: bigint[];
  closeCount: number;
  maSum: bigint;
  confirmed: number;
  lastExit: number;
  pending?: PendingOrder;
};
type Decision =
  | { action: 'hold' }
  | { action: 'buy'; pct: number }
  | { action: 'sell'; pct: 100 };

const HOLD = { action: 'hold' } as const;
const AMOUNT_FIELDS = ['open', 'high', 'low', 'close', 'volume'] as const;
const DECIMAL_INTEGER = /^[+-]?[0-9]+$/;

function newAssetState(): AssetState {
  return {
    qty: 0n,
    close: 0n,
    closes: new Array<bigint>(RING_SIZE),
    closeCount: 0,
    maSum: 0n,
    confirmed: 0,
    lastExit: -Infinity,
  };
}

const assets: Record<Asset, AssetState> = {
  ETH: newAssetState(),
  SOL: newAssetState(),
  RAY: newAssetState(),
};
const assetStates = Object.values(assets);

let btc = UNIT;
let peak = UNIT;
let step = -1;
let previousTime = -Infinity;
let brakeUntil = -1;
let filledTrades = 0;

function parseCandle(line: string): Candle | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (value === null || typeof value !== 'object') return;

    const fields = value as Record<string, unknown>;
    const { asset, t } = fields;
    if (asset !== 'ETH' && asset !== 'SOL' && asset !== 'RAY') return;
    if (typeof t !== 'number' || !Number.isFinite(t)) return;
    for (const field of AMOUNT_FIELDS) {
      const amount = fields[field];
      if (typeof amount !== 'string' || !DECIMAL_INTEGER.test(amount)) return;
    }

    return { asset, t, open: BigInt(fields.open as string), close: BigInt(fields.close as string) };
  } catch {
    return;
  }
}

function afterFee(amount: bigint): bigint {
  return amount * 9970n / 10000n;
}

function recordClose(state: AssetState, close: bigint): bigint | undefined {
  const { closeCount, closes } = state;
  const lookback = closeCount >= MA_LEN ? closes[(closeCount - MA_LEN) % RING_SIZE] : undefined;
  state.close = close;
  closes[closeCount % RING_SIZE] = close;
  state.closeCount += 1;
  state.maSum += close - (lookback ?? 0n);
  return lookback;
}

function updateTrend(state: AssetState, close: bigint, lookback: bigint | undefined): boolean {
  if (lookback === undefined) {
    state.confirmed = 0;
    return false;
  }

  const above = Number(close) / (Number(state.maSum) / MA_LEN) - 1;
  const ret = Number(close) / Number(lookback) - 1;
  state.confirmed = above > ENTER_ABOVE && ret > ENTER_RET ? state.confirmed + 1 : 0;
  return above < -EXIT_BELOW || ret < -EXIT_RET;
}

function decide({ asset, t, open, close }: Candle): Decision {
  if (t > previousTime) {
    previousTime = t;
    step += 1;
    for (const state of assetStates) {
      if (state.pending && state.pending.step < step - 1) delete state.pending;
    }
  }

  const state = assets[asset];
  const order = state.pending;
  if (order && order.step < step) {
    if (open > 0n) {
      if (order.side === 'buy') {
        btc -= order.amount;
        state.qty += afterFee(order.amount) * UNIT / open;
      } else {
        state.qty -= order.amount;
        btc += afterFee(order.amount * open / UNIT);
      }
      filledTrades += 1;
    }
    delete state.pending;
  }

  const lookback = recordClose(state, close);
  let invested = 0n;
  let reserved = 0n;
  let hasPosition = false;
  let hasPending = false;
  for (const position of assetStates) {
    invested += position.qty * position.close / UNIT;
    if (position.qty > 0n) hasPosition = true;
    if (position.pending) {
      hasPending = true;
      if (position.pending.side === 'buy') reserved += position.pending.amount;
    }
  }
  const equity = btc + invested;
  if (equity > peak) peak = equity;

  if (step >= brakeUntil && hasPosition && equity * 100n < peak * (100n - BRAKE_DD)) {
    brakeUntil = step + BRAKE_COOLDOWN;
  }
  const braking = step < brakeUntil;

  if (state.pending || equity === 0n) return HOLD;

  const trendBroken = updateTrend(state, close, lookback);
  if (close <= 0n) return HOLD;

  if (state.qty > 0n) {
    if (!braking && !trendBroken) return HOLD;
    const requestedQty = equity * UNIT / close;
    const amount = requestedQty < state.qty ? requestedQty : state.qty;
    state.pending = { side: 'sell', amount, step };
    state.lastExit = step;
    return { action: 'sell', pct: 100 };
  }

  if (braking || 100n * invested >= MAX_INVESTED * equity) return HOLD;

  const fallback = step >= FALLBACK_STEP && filledTrades === 0 &&
    !hasPosition && !hasPending && state.closeCount > MA_LEN;
  if (!fallback && (state.confirmed < CONFIRM || step - state.lastExit < REENTRY_COOLDOWN)) {
    return HOLD;
  }

  const desired = fallback ? 20n : WEIGHT_PCT;
  const affordable = 100n * (btc - reserved) / equity;
  const pct = desired < affordable ? desired : affordable;
  if (pct < 20n) return HOLD;

  state.pending = { side: 'buy', amount: equity * pct / 100n, step };
  return { action: 'buy', pct: Number(pct) };
}

function processLine(line: string): void {
  const candle = parseCandle(line);
  process.stdout.write(JSON.stringify(candle ? decide(candle) : HOLD) + '\n');
}

let inputBuffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  inputBuffer += chunk;
  let start = 0;
  let newline = inputBuffer.indexOf('\n');
  while (newline !== -1) {
    const end = newline > start && inputBuffer[newline - 1] === '\r' ? newline - 1 : newline;
    processLine(inputBuffer.slice(start, end));
    start = newline + 1;
    newline = inputBuffer.indexOf('\n', start);
  }
  inputBuffer = inputBuffer.slice(start);
});
process.stdin.on('end', () => {
  if (inputBuffer.length > 0) processLine(inputBuffer);
});
