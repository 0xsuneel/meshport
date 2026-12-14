# MeshPort UI: demo vs. current app, and a plan for the new UI

Compared: `MeshPort-Web-Demo.zip` (static vanilla-JS demo, 1440×900 and 390×844 screenshots of 13 routes)
against our React app (`src/`, at `6651b91`). Our signed-in screens can't run here without Supabase/Circle
keys, so they were judged from the real-app screenshots in the demo's `assets/guide/`, the public pages
(landing, `/guide`), and the source.

---

## 1. What the demo does better (keep these)

| Area | Demo | Ours |
|---|---|---|
| **Desktop shell** | Fixed 232px sidebar grouped as *Menu / Explore / Settings*, account switcher at top, one top bar with search (⌘K), My QR, **Scan QR** (primary), bell, avatar. | Flat 10-item sidebar (Home, Pay, Receive, Swap, Chats, Hub, P2P, Rewards, Activity, Settings), with no grouping. Actions (Pay/Receive/Swap) are mixed in with destinations. |
| **Desktop layout** | Every page sits on the same card grid: 2 columns, 22px gap, 21px radius. Home is balance + *Manage money* + *Payment services* + *Recent activity* + *Reminders*. Chat, Hub, and P2P are main card + side card. | Mostly a phone layout stretched or centred. 548 `isDesktop` branches build separate desktop trees one page at a time. |
| **Mobile nav** | Home · Chat · **Scan** (raised) · Activity · **More**. Everything else is one tap away under More. | Home · Chats · Scan · **Rewards** · Activity. Rewards gets a permanent tab, and there's no "More", so Hub, P2P, Split, Insights, and Settings are hard to find. |
| **Balance card** | One deep-green card: label + eye toggle, big number with small decimals, local-currency estimate, network pill. 4 round actions sit across the bottom edge. | Similar idea, but redesigned ~10 times in the last 4 days (see §2.1). |
| **Lists** | One row pattern everywhere: avatar with direction badge, name, "type · time", status pill, signed amount + token. | Activity rows, contact rows, chat rows, and P2P rows each have their own spacing, font sizes, and badges. |
| **Section headers** | "Title ........ View all" on every card. | Mix of ALL-CAPS labels (RECENT, CONTACTS, TODAY, WALLET), title-case headings, and "View all" links. |
| **Tokens** | ~12 CSS variables (`--bg --paper --ink --muted --border --brand --mint --positive --bad`, `--radius 21px`, `--gap 22px`), and the same set for light and dark. | Good token system in `index.css`/Tailwind, but it's bypassed (see §2.2). |
| **Naming** | Send · Receive · Swap · Chat & Pay · Multichain Hub · P2P market · Split bills. | Pay / "Pay on Arc" / Pay-Send, Chats, "Split Expense" / Split, P2P / P2P Marketplace, Settings → `/profile`. |

## 2. Our mistakes

### 2.1 Process
1. **No fixed spec for Home.** Commits between 11 and 14 Dec flip it back and forth ("back to the old design", "old sizes back", "a little shorter", "5% narrower… 5% taller", "teal → deep green"). Every change is a pixel tweak with no reference to check against, so it never settles.
2. **Brand colour changed by search-and-replace.** The demo uses `#076c58`/`#075849` teal. We switched to `#092A23` "everywhere" by hand, and the guide screenshots still show the old teal.

### 2.2 Code that causes visual drift
| Metric (src/**/*.tsx) | Count |
|---|---|
| Inline `style={{…}}` | **4,686** |
| Hard-coded hex colours | **335** |
| Arbitrary `text-[Npx]` sizes | **1,153 uses, 32 distinct sizes** (11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15 …) |
| Distinct `rounded-[…]` values | 11 |
| `isDesktop` branches | 548 |
| Largest screens | ChatPage 5,877 lines · HomePage 4,472 · MultichainTransferPage 4,309 · P2PPage 2,574 · PaySendPage 2,184 · SwapPage 2,143 |

With half-pixel type steps and inline styles, no two screens match, and dark mode or a brand change can't be
applied in one place. `src/components/ui` has 62 components, but features build their own copies (for example
`features/business/ui/primitives.tsx`).

### 2.3 Visible UX issues (from the real-app screenshots)
- Raw `0x05d0…e126e0` addresses on Home, Receive, and Profile. Usernames (`sunil.arc`) should lead, and the address should sit behind "Copy address".
- Swap shows a permanent yellow "liquidity may be unstable" warning above the form. P2P shows a permanent demo disclaimer. These should be inline, dismissible notes.
- Swap and Pay have no desktop layout: a giant centred phone column.
- Hub hero splits "Available to transfer / Available to bring" with a dashed divider and tiny chain icons. The demo's two plain stat cards are easier to read.
- Activity rows repeat "Completed · Arc · 3m ago" in green on every row. The demo shows a status pill only when it matters, and its rows are calmer.
- Empty states are plain grey text in a dashed box (P2P "No sell offers", Rewards "Recent activity").

## 3. Demo mistakes (don't copy these)
- On mobile, `#send`, `#receive`, and `#swap` render the **More services grid** instead of the screen. These flows only exist as modals, so deep links break.
- Desktop `#send` shows the full services grid under the title "Send money".
- Mobile Chat stacks the chat list **and** an empty "Select a conversation" card. The detail pane should be hidden on phones.
- Mobile Activity: the search placeholder and the "All types" select get truncated ("All typ").
- It also has ~25 distinct font sizes in rem (0.75, 0.765, 0.77, 0.8, 0.815, 0.82 …). It drifts like ours, just less.
- Some actions are only reachable from the Reminders card (Pending transfer → Review).

---

## 4. Plan for the new UI

**Goal:** take the demo's *structure* (shell, grid, nav, row pattern) and keep our *real flows*. Fix the drift at
the token and primitive level first, so screens can't diverge again.

### Phase 0: Freeze a reference (½ day)
- Commit the demo's screenshots for the 13 routes in `docs/ui-reference/` (desktop and mobile).
- From now on, every UI PR states which reference screen it matches. **Stop one-off pixel tweaks on Home.**

### Phase 1: Design tokens (1 day)
- Pick **one** brand green and define it once in `index.css`. Use `#092A23` for the hero/brand fill and a lighter `--brand-text` for links.
- Type scale: **6 steps only**: 12 / 13 / 15 / 17 / 22 / 32 (+ 44 for the balance). Add them as Tailwind `fontSize` names (`text-cap`, `text-sm`, `text-body`, `text-title`, `text-h2`, `text-h1`, `text-display`).
- Radius: 3 steps (`10` controls, `16` rows/pills, `20` cards). Spacing: 4px grid; card padding 20 (mobile 16), grid gap 20.
- Add an ESLint rule (`no-restricted-syntax`) that bans new `text-[Npx]`, `rounded-[…]` and hex literals in `.tsx`.

### Phase 2: Primitives (2–3 days), in `src/components/ui`
`Card` (title + optional "View all") · `ListRow` (avatar+badge / title / sub / pill / amount) · `StatCard` ·
`ActionTile` (round icon + label) · `Segmented` tabs · `Field` / `Select` / `AmountInput` · `StatusPill` ·
`EmptyState` (icon + line + CTA) · `InlineNotice` (dismissible) · `AddressChip` (username first, copy address).
Remove the duplicates in `features/*/ui`.

### Phase 3: App shell (2 days)
- **Desktop (≥980px):** grouped sidebar like the demo (*Menu:* Home, Activity, Chat & Pay, Insights · *Explore:* Multichain Hub, P2P, Split bills, Rewards, More services · Settings, Help). Move Pay/Receive/Swap out of the sidebar into the Home balance card and a top-bar **Scan QR** / **My QR**. Top bar: search (⌘K) · My QR · Scan QR · bell · avatar menu. Account switcher at the top of the sidebar for business accounts.
- **Mobile:** Home · Chat · Scan (raised) · Activity · **More**. Rewards moves into More and Home.
- A single `<PageGrid main side>` replaces the per-page `isDesktop` trees: one column on phones, `main | side` on desktop.

### Phase 4: Screens, in this order (about 1 day each, split the big files as you go)
1. **Home:** balance card (eye, decimals, ≈ local, network pill, Send/Receive/Swap/More) · Pay again · Recent activity (5 rows) · *side:* Manage money, Payment services, Reminders. Break `HomePage.tsx` into section components.
2. **Activity:** one `ListRow`, date groups, search + type filter + date + Export on one line (no truncation on mobile).
3. **Send/Pay, Receive, Swap:** real routes (fix the demo's modal-only problem). Desktop shows form + side card (recent recipients / your QR / rate & route). Warnings become `InlineNotice`.
4. **Chat & Pay:** desktop list | conversation split. On mobile, show the list only.
5. **Multichain Hub:** 2 stat cards · Transfer/Bring/Activity/Recover segmented · *side:* Recent transfers, Network balances.
6. **P2P:** offers list with filters · *side:* Your trades, Escrow guide.
7. **Insights, Rewards, Split, Settings/Profile, Business, Admin:** re-skin onto the primitives.

### Phase 5: Guard rails (ongoing)
- Playwright screenshot test of the shell plus each Phase 4 screen at 390 and 1440, with mocked stores, so drift shows up in review.
- Rename to a single vocabulary: **Send, Receive, Swap, Chat & Pay, Multichain Hub, P2P market, Split bills, Settings** (`/settings`, keep `/profile` as a redirect).
- Re-take the `/guide` screenshots after Phase 4 so the guide matches the app.

### Definition of done
- No `text-[Npx]`, hex, or `rounded-[…]` left in redesigned screens. Lint passes.
- Each Phase 4 screen matches its reference at 390 and 1440 and works in dark mode.
- Every flow has a real URL, so the demo's deep-link bug doesn't come over.
