# Credits

This app is under the MIT License (`LICENSE`). Indicators ported from other people's open-source work keep their own
licences, below; each file keeps its own header.

| Indicator | File | Author and licence |
|---|---|---|
| PSwingPlus | `src/lib/indicators/pattySwing.ts` | arleay, "PattySwingPlus", MPL-2.0 |
| TZoneIN+ | `src/lib/indicators/tzoneIn.ts` | arleay, MPL-2.0 |
| LRLR | `src/lib/indicators/lrlr.ts` | arleay, MPL-2.0 |
| LIT Framework | `src/lib/indicators/litFramework.ts` | arleay, MPL-2.0 |
| ICT Setup Builder | `src/lib/indicators/ictSetupBuilder.ts` | arleay, MPL-2.0 |
| VShapeS+ | `src/lib/indicators/vshapes.ts` | arleay, MPL-2.0 |
| AutoOTE+ | `src/lib/indicators/autoOte.ts` | arleay, MPL-2.0 |
| HTF candles' SMT and PSP | `src/lib/htf/flags.ts` | Gregorius_XV & cdikici71, "GXV HTF Profiler-PRO", MPL-2.0 |
| Boom° | `src/lib/indicators/boom/` (index, model, panels, liquidity, sequence) | athenav135, "Boom°" (github.com/athenav135/minions), MPL-2.0 |
| Boom°'s SMT lines | `src/lib/indicators/boom/smt.ts` | Gregorius_XV & cdikici71, "GXV HTF Profiler-PRO" SMT engine, which Boom° carries, MPL-2.0 |
| The Day map's CISD lines, dots and C zones | `src/lib/indicators/boom/chartModel.ts` | Boom°'s model again, athenav135, MPL-2.0 |
| 7h° | `src/lib/indicators/sevenH.ts` | Athenav135, "7h°"; the 7-hour session idea is AMTrades', whom the script credits. The script states no licence |
| IFVG | `src/lib/indicators/ifvg.ts` | Canto Lab, "IFVG Ultimate+", MIT, "just don't sell it" (github.com/cantolab/IFVG-Ultimate-Dodgy); see `licenses/IFVG-Ultimate-Plus.txt` |

The chart is drawn with TradingView's Lightweight Charts (Apache-2.0, https://www.tradingview.com/). Its logo is
hidden on the chart, so this credit and the Credits card on the Settings page, which links to TradingView, stand in
for it, as its notice asks.

Canto Lab's repository has no licence file or copyright line (read 2 Dec 2026); its README says "MIT. Do whatever you
want with it. Just don't sell it." That statement and the MIT License's text are in `licenses/IFVG-Ultimate-Plus.txt`,
and `ifvg.ts` carries the notice at its top. This app is free; it is not sold.

Boom°'s Entry Zone can instead show T-Spots after ICT2023Trader's Fractal Model (github.com/ict2023trader/Indicators).
That script states no licence, so none of its code is used: the T-Spots in `boom/model.ts` are this app's own code, written
from how the Fractal Model's zones behave on the chart, and credited here for the idea.

Services this app talks to, with your own accounts and keys: ProjectX Gateway API, Tradovate, Databento,
Forex Factory's calendar export. This project is not affiliated with any of them.

The replay video is encoded in the browser with Mediabunny (MPL-2.0, https://mediabunny.dev/), used as a package and
not changed.
