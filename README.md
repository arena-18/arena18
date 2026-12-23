# Arena 18

**[arena18.app](https://arena18.app)** · **[Discord](https://arena18.app/discord)** · free · open source · runs on your computer

A free futures trading desk for prop traders that runs on your own computer: a chart to trade from, a prop firm simulator to backtest
on, copy trading across your accounts, a journal, and a check on every account before you walk away.

It works on simulated prices and a paper account out of the box. Live prices and real accounts are yours to add:
TopstepX with your own ProjectX API key, Lucid and Tradeify through Tradovate's own sign-in.

![The Trade page of Arena 18, on simulated prices](site/shots/trade.jpg)

## Install

**Mac.** Open Terminal (⌘ Space, type Terminal) and paste:

```
curl -fsSL https://arena18.app/install.sh | sh
```

**Windows.** Open PowerShell (Windows key, type PowerShell) and paste:

```
irm https://arena18.app/install.ps1 | iex
```

It takes about a minute and opens in your browser. It needs no password, and puts everything in one folder,
`arena18` in your user folder. If the computer has no [Node.js](https://nodejs.org) 20.9 or later, it gets a copy for
this app alone, inside that folder. Those two addresses hand on to [install.sh](install.sh) and
[install.ps1](install.ps1) in this repository: read them first if you like.

Afterwards open **Arena 18** from your Applications or the Start menu. On a Mac the app runs in the background and starts
when you log in; on Windows it runs in a small window, and closing that window stops it.

The first launch walks you through the setup: your market and risk a trade, then, if you have them, your ProjectX key for
live prices, your accounts, and a Databento key for real sessions to backtest. All of it is optional and is in Settings
afterwards.

Built and used every day on macOS. The Windows version is new: every change is installed and started on Windows by an
automatic check, but nobody has traded on it daily yet. Something wrong? Settings has **Report a problem**, or ask in the
[Discord](https://arena18.app/discord).

### Updating

Paste the same line again, with no trade on: the app restarts, which signs you out of Tradovate. Your trades, keys and
settings stay. Settings says when a newer version is out (it asks GitHub twice a day at most; `UPDATE_CHECK=off` in
`.env.local` stops it).

### Removing it

On a Mac: `sh ~/arena18/scripts/arena18.sh uninstall`, then delete the folder. On Windows: close its window, delete
the folder and the Start menu shortcut. The folder holds your journal; Settings can download a backup first.

### From git, and on Linux

```
git clone https://github.com/arena-18/arena18.git
cd arena18
npm install
npm run build
npm start
```

Then open http://127.0.0.1:3000. On a Mac, `npm run app:install` runs it in the background from login
(`PORT=3020 npm run app:install` for another port), and after a `git pull`, `npm run app:update` builds beside the running
app and restarts it. Also `app:status`, `app:logs`, `app:restart`, `app:stop`, `app:start` and `app:uninstall`. With live
trading on it keeps the Mac from sleeping on its own while it runs. The Mac line above installs on Linux too, and says how
to start it.

`npm run dev` (a development server, slower than the build), `npm test` (unit tests, Vitest) and `npm run typecheck`.

## The pages

| Page | What it does |
|---|---|
| Trade | One to three charts, live or simulated, each with its own market and timeframe. Long or Short drops a position box beside the last candle, sized to your risk; drag its lines, then press Enter or the button on the bar under the chart, the panel open or not. Once in, the stop and target are lines you drag, with break-even, a trail, adding and scaling out on the same bar, for one account or a whole copied trade. On a Risk-Sync trade the bar always says where each leg stands, and a stop you drag says what it does to an entry still waiting: it holds just short of it, and past it the entry's own tag reads "cancels here". A finished trade stays on the chart for the rest of the trading day as the box it was traded on, with how it ended and its R (its dollars under the pointer, an × to put it away); X hides and shows them all, or shows them only while held. Z, or a double click on the box, zooms the prices in on the trade; again zooms back out. Right-click the chart to order or set an alert at any price. Drawing tools down the left, indicators, layouts that save themselves and can be sent to someone as a code (Layouts, Share this one; they press Load a code), a replay of any past candle, and one-click trading with a sound on fills. |
| Backtest | Past New York sessions replayed minute by minute and traded with the same box, on a prop account run through its firm's rules: 50K plans at Topstep, Lucid, Tradeify, Take Profit Trader, Tradeday and FundedNext, or your own plan with any firm's rules typed in. Each plan shows the date its rules were read. One account, or several copying each other. A run ends on a card when the account passes, fails or pays out. |
| Journal | Every trade once, in R or dollars. Today asks "Did you keep your plan?" before a trade's result shows, then plays it out; Calendar is the month, each week's review and the year; Edge says what works, what costs you and how sure it is, and finds trades in plain words ("shorts after 11"); Stats counts your model's trades to a hundred, shows what you control each week (plan kept, losses kept to 1R, winners held to target), says how long a losing run to expect at your win rate, with an example hundred trades that has such runs and still ends up, and what sizing evals and funded accounts for so many losses gives you, each number yours to pick, and holds every number, with the largest drawdown and how long winners and losers were held; What if plays your trades again with another target, fewer a day or a break after a loss. A pattern can be made a rule, which the Trade page warns you of or holds a new order for. A loss taken by the plan is grey, not red. A trade's Share opens the share studio: the trade as clean cards you mark up, an SMT and PSP check against the other markets of its group (each market's prices drag to stretch its candles, as a chart's price scale does, and F is full screen), and a short video of the cards made in your browser, with your voice over it if you like. Its Mark up on chart opens the Trade page on the trade's day, clean, with the trade drawn: switch markets and timeframes, draw, and Save card (⌘↵) keeps what the chart shows as a card of that trade, another market's card naming its market; what you draw there stays with the trade, off your live chart. The recording stays on your computer. |
| Accounts | One answer first: is anything open that should not be? Then each account's balance and how many full losses it can take before the firm's floor. |
| Settings | Your keys, your accounts, older history for backtests, live trading, the prop firm links, your saved data, and credits. |

Markets: NQ, MNQ, ES, MES, YM, MYM, RTY, M2K, CL, MCL, RB, HO, GC, MGC and SI.

## Copy trading

On the Trade page's panel, one list of accounts, each with its own dollar risk: every account on it takes your trade,
sized to its own risk. Two switches on that list, both off until you want them:

- **Risk-Sync** splits one idea across legs, each leg's accounts entering further toward the stop.
- **Copy from the broker's platform** repeats trades you place on the lead account in the broker's own platform on the
  other accounts.

A running trade is always drawn on the chart with its legs. An evaluation can be closed by itself at its pass mark,
read from the balance the firm's dashboard shows, so a consistency rule is counted.

## Indicators

- **Standard:** Volume, VWAP, EMA, SMA, Bollinger Bands, RSI, MACD, ATR, Previous Day High & Low, Opening Range,
  Session Highs & Lows.
- **This app's own:** Day map (levels and SMTs), Relevant Swings, Session Volume Profiles, NY Overnight Profile,
  Volume Profile · Right.
- **Ported from free scripts, with their authors' credit:** Boom°, 7h°, IFVG, PSwingPlus, TZoneIN+, LRLR, LIT Framework,
  ICT Setup Builder, VShapeS+ and AutoOTE+. Each port says where it differs from the original. See `CREDITS.md`.

## Real accounts

- Real orders are refused unless `LIVE_TRADING=on` is in `.env.local`. Settings opens the file; you add the line
  yourself, then restart the app.
- A new trade is only sent to a real account while the charts are on live prices. On simulated prices the app refuses
  it, as the entry, stop and target would come from prices the market never traded. Closing and cancelling always work.
- Every real entry asks first, unless you turn on one-click for that page (it is off again when the page reloads).
  Moves that take risk off never ask; a stop moved further away always does.
- Break-even, the trail and clearing leftover orders run on this app's server on your computer, so they keep working
  with the page closed but not with the app stopped. Your stop and target rest at the broker.
- TopstepX accounts come with your ProjectX key. Lucid and Tradeify accounts trade through Tradovate, which gives prop
  accounts no API: "Sign in to Tradovate" (first run, Settings, Accounts or the copy trading list) opens Tradovate's
  own sign-in page in a Chrome window, and you sign in there. The app never sees your password and keeps only the
  session, in memory, until it restarts. It is not an official Tradovate connection, and Tradovate may sign you out
  elsewhere.
- Check your firm's current rules on API and automated trading before connecting an account.

## Your data

Everything stays on your computer: keys in `.env.local`, everything else in `.data/`. None of it is sent anywhere but the
broker and data services you connect. The app itself fetches a news calendar and asks GitHub whether a newer version is out,
and tells them nothing about you. The app only answers this computer (127.0.0.1). Settings can download a backup.

## Prop firm links

A backtest that passes, fails or pays out ends on a card listing the firms. Their links and any affiliate code are set
in `src/lib/affiliate/firmLinks.ts`. A firm with no affiliate set gets a plain link to its site, and the card only says
a link pays a commission when one does.

## What is where

| Folder | What it holds |
|---|---|
| `src/app`, `src/components` | The pages, and the chart's drawing and interaction |
| `src/lib/market` | Bars, timeframes, sessions, the live and simulated feeds, volume profiles |
| `src/lib/indicators` | The indicators, listed in `registry.ts` |
| `src/lib/broker`, `src/lib/trading` | The paper and live brokers, position maths, order checks, the open-orders board, account health |
| `src/lib/practice` | Playing a trade out on 1-minute candles, sessions, and prop firms' rules (`prop/`) |
| `src/lib/journal`, `src/lib/share` | The journal's store, entries and statistics; the share cards and their video |
| `src/server/projectx` | ProjectX Gateway API: history, the market and user streams, request limits |
| `src/server/trading` | Order placement, its guards, Tradovate, and the server keeper for break-even and the trail |
| `src/server/history` | Older minute history through your own Databento key |
| `src/lib/risksync`, `src/server/risksync` | The copy trading list and Risk-Sync's engine |
| `src/lib/copy`, `src/server/copy` | Copying trades placed in the broker's own platform. It leaves alone the accounts of a trade armed in the app (`src/server/trading/engineHolds.ts`) |

## No warranty

This software comes with no warranty. Trading futures risks real money; test on paper first. Nothing in it is
financial advice. It is not affiliated with any prop firm, broker or data vendor.

## Licence

MIT, in `LICENSE`. The indicator files ported from other people's scripts keep their own licences: those from MPL-2.0
sources keep their headers and stay under MPL-2.0, and the IFVG port is under its own notice in `licenses/`. See
`CREDITS.md`.
