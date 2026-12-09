// Prints how much of the net PnL the top-3 coins contribute, for a params override.
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';
const kit = process.argv[2];
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const r = simulate(ds, hello, createStrategy(params));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(4);
const sorted = [...r.perMint.entries()].sort((a, b) => (a[1] > b[1] ? -1 : 1));
const top3 = sorted.slice(0, 3).reduce((s, [, v]) => s + v, 0n);
const wins = r.trips.filter((t) => t.pnl > 0n).length;
console.log(`net ${sol(r.netPnl)} trips ${r.trips.length} wins ${wins} dd ${r.maxDrawdown.toFixed(4)}`);
console.log(`top3 ${sol(top3)} (${sorted.slice(0,3).map(([,v])=>sol(v)).join(', ')})  net-without-top3 ${sol(r.netPnl - top3)}`);
console.log(`worst3 ${sorted.slice(-3).map(([,v])=>sol(v)).join(', ')}`);
const pos = sorted.filter(([,v])=>v>0n).length, neg = sorted.filter(([,v])=>v<0n).length;
console.log(`coins positive ${pos} negative ${neg}`);
