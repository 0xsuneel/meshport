# Wallet frame

MeshPort's wallet keys live in one place: a small page on its own origin,
`wallet.meshport.xyz` (`wallet-frame/`), embedded in the app as a hidden
iframe. The app (`meshport.xyz`) never holds a private key or a recovery
phrase. It holds an address and a signer that asks the frame to sign.

This is the same split hosted wallets use (Circle's wallet frame is `pw-auth.circle.com`).

```
 meshport.xyz (app)                                wallet.meshport.xyz (frame)
 ┌──────────────────────────────┐   postMessage    ┌────────────────────────────────┐
 │ src/wallet/                  │ ───────────────► │ wallet-frame/src/main.ts       │
 │  frameClient.ts  (transport) │                  │  - checks origin + parent      │
 │  account.ts      (signer)    │ ◄─────────────── │  - signs, returns signature    │
 │  index.ts        (API)       │  results only    │ wallet-frame/src/vault.ts      │
 │ store: signer = WalletAccount│                  │  - keys: memory + frame storage│
 └──────────────────────────────┘                  └────────────────────────────────┘
          ▲  visible iframe (reveal.html#t=<ticket>)        │ BroadcastChannel
          └───────────── phrase / key shown by the frame ◄──┘ (same origin only)
```

The browser keeps the two origins apart. Code running in the app, whether
its own, a dependency, or an injected script, can't read the frame's
memory, `localStorage`, `sessionStorage` or IndexedDB.

## What the app can ask

`src/wallet/protocol.ts` is the whole contract. No request returns key
material:

| Request | Returns |
|---|---|
| `create`, `import`, `adopt` | address |
| `unlock`, `status` | booleans, counts, lockout ms |
| `sign:message`, `sign:typed-data`, `sign:transaction` | signature / signed bytes |
| `mnemonic:check` | ok + wrong word positions (never the words) |
| `chat:seed` | the chat identity seed, a separate, domain-separated key |
| `reveal:grant` | a one-time ticket for `reveal.html` |
| `passkey:begin`, `passkey:result` | a ceremony ticket for `passkey.html`; then a passkey public key or a Safe-format signature |

Secrets are shown only by `wallet-frame/reveal.html` inside a visible
iframe (`components/wallet/WalletSecretFrame.tsx`). It redeems a two-minute,
single-use ticket from the hidden frame over a same-origin
`BroadcastChannel`. Copy-to-clipboard happens inside the frame too.

The Safe wallet's passkey owner works the same way: `wallet-frame/passkey.html`
in a visible iframe (`components/wallet/WalletPasskeyFrame.tsx`, with
`allow="publickey-credentials-create; publickey-credentials-get"`). Browsers
only run WebAuthn in a cross-origin frame after a tap inside it, so the
person taps the page's button. The page claims the ceremony from the hidden
frame (first claim only, three minutes) and sends back the outcome; the app
polls `passkey:result`, which hands it out once. The passkey's RP ID is
`VITE_WALLET_RP_ID` (the app's site, e.g. `meshport.xyz`), or the frame's
host in development. For now the page signs the hash the app asks for; a
frame-rendered summary of the transaction comes with the confirmation screen.

## Boundary checks

- **Frame**: answers only messages whose `origin` is listed in
  `VITE_WALLET_PARENT_ORIGINS` and whose `source` is its own `window.parent`.
  It replies to that exact origin, never `'*'`. Unknown methods, including
  prototype names, are refused.
- **App**: accepts replies only from `VITE_WALLET_ORIGIN` and from that
  iframe's own `contentWindow`.
- **Frame hosting** (`wallet-frame/vercel.json`): `frame-ancestors` lists the
  app's origins, and `connect-src 'none'` means the frame can't make network
  requests at all, so a compromised dependency inside it has no fetch/XHR to
  exfiltrate with. Also `img-src 'none'`, `form-action 'none'`,
  `base-uri 'none'` and `Referrer-Policy: no-referrer`.
- **App CSP** (`vercel.json`): `frame-src 'self' https://wallet.meshport.xyz`.

## Storage inside the frame (`vault.ts`)

| Copy | Where | Protection |
|---|---|---|
| Open key | memory | dropped on lock / logout / reload |
| Session copy | frame `sessionStorage` | sealed with the frame origin's non-extractable AES key |
| Passcode copy (create / import) | frame `localStorage` | PBKDF2-SHA256 600k → AES-GCM, then device-sealed |
| Recovery phrase | frame `localStorage` | same as the passcode copy |

Passcode guessing is limited **in the frame** (5 free tries, then 30 s
doubling up to 1 h), because a script in the app could otherwise call
`unlock` in a loop.

The format is the app's existing one (`lib/security.ts`).

## Signers

- **viem**: `walletAccount(address)` is a `LocalAccount`. Use it anywhere
  viem takes an account. Only plain transaction fields are posted to the
  frame.
- **ethers**: `toEthersSigner(account)`, an `AbstractSigner`, produces
  byte-identical output to `ethers.Wallet` (`src/wallet/account.test.ts`).
- **Circle App Kit**: `createWalletAdapter({ account, getProvider })` is the
  drop-in for `createEthersAdapterFromPrivateKey`. It subclasses
  `EthersAdapter.switchToChain` so the signer re-attaches to *your*
  `getProvider` result (relayed providers, Arc forwarders) the way a
  `Wallet` does. It relies on `adapter-ethers-v6` 1.9.x internals
  (`_signer`); re-check on upgrade.

## Moving existing users (`migrateLegacyKey`)

Before the frame, the app kept a session copy, a social device copy and
passcode copies on its own origin. On first open, `restoreWallet.ts`
decrypts whatever is there (with the passcode when needed), hands it to the
frame once (`adopt`), and deletes the app-side copy. A legacy passcode copy
is deleted only after the frame holds a passcode copy too, so no session
can end with the wallet unopenable.

## Development

```
npm run dev          # app on http://localhost:5173
npm run dev:wallet   # frame on http://localhost:5174
```

Both have dev defaults, so no env vars are needed locally.

## Deployment

A **second Vercel project** on the same repo:

- Root Directory: `wallet-frame` (its `vercel.json` builds with
  `cd .. && npm run build:wallet`, output `dist`).
- Domain: `wallet.meshport.xyz`. It must be a subdomain of the app's site
  (same-site, so its storage is first-party, not partitioned or capped like
  third-party storage).
- Env: `VITE_WALLET_PARENT_ORIGINS=https://meshport.xyz,https://www.meshport.xyz`.
  The app project needs `VITE_WALLET_ORIGIN=https://wallet.meshport.xyz`.

Deploy the frame **before** the app. An app build without a reachable frame
can't open any wallet.

## Known limits (updated 5 Dec 2026)

What has moved into the frame since Phase 1:

- **Confirming a payment, swap, bridge or claim.** The passcode or
  fingerprint is entered on the frame's own page (`confirm.html`, shown in
  the app's passcode sheet as an iframe; `lib/walletConfirm`). The app never
  sees it. A payment is approved with its exact transaction, which the frame
  decodes and signs once. A swap, bridge or claim gets a spend limit that the
  frame counts every signature against for 2 minutes (`policy.ts`). Anything
  outside that limit is refused and shown on its own (`lib/walletApproval`).
  So a script running in the app can't make the frame move more than the
  person approved (within a spend limit's 2 minutes, it can still use what
  is left of that limit).
- **Showing a recovery phrase or key** happens on `reveal.html`, inside the
  frame's origin.
- **Passkeys.** The WebAuthn ceremony runs on `passkey.html` in the frame
  (the RP ID is the app's site, which the wallet subdomain may claim). Only a
  public key or a signature leaves the frame.

What is still typed in the app:

- **The lock-screen passcode** (and the keypad fallback). The frame only
  *checks* it (`passcode:check`, with its lockout); it approves no signature.
  A script in the app could record it there, but it would still need the
  frame's own confirmation page to move funds.
- **An imported seed phrase or private key** (`import`) passes through the
  app once, on its way to the frame. A script running in the app at that
  moment could capture it. Moving this input onto a frame page is the
  remaining step.
