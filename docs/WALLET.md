# Wallet

MeshPort has no built-in wallet. The wallet frame (`wallet.meshport.xyz`,
`wallet-frame/`) and every create / import flow (recovery phrase or private
key), backup, reveal and wallet-side confirm page were removed on 8 Dec 2026.

People sign in with **Connect wallet**: the wallet they already use, through
Reown AppKit (WalletConnect's kit). One menu covers:

- browser-extension wallets found through EIP-6963 (MetaMask, OKX, Rabby,
  Coinbase, Phantom's EVM wallet…), shown as "Installed";
- phone wallets through WalletConnect: a QR code on a computer, a deep link
  into the wallet app on a phone;
- the full WalletConnect list (500+ wallets), searchable. MetaMask, OKX,
  Trust and Coinbase are pinned at the top (`FEATURED_WALLET_IDS`).

Smart-contract wallets are not supported: sign-in (`prove-wallet`,
`bind-session`) checks ordinary wallet signatures, so AppKit's built-in
Coinbase button (Base Account, a smart wallet) is turned off
(`enableCoinbase: false`). The Coinbase Wallet app and extension still
connect through WalletConnect / EIP-6963.

## Setup

`VITE_REOWN_PROJECT_ID` - a free project id from https://dashboard.reown.com.
Add every domain the app runs on (meshport.xyz, preview domains, localhost)
to the project's allowlist. It is public by design. Without it the sign-in
screen says wallet connect isn't set up.

The CSP (`vercel.json`) allows WalletConnect's font host
(`fonts.reown.com`) and its Verify iframe (`verify.walletconnect.org` /
`.com`); its API, relay and RPC hosts are covered by `connect-src https: wss:`.

## How a connected wallet signs

`src/wallet/external.ts` turns the wallet's EIP-1193 provider into the app's
`WalletAccount`:

| The app asks | The wallet does |
|---|---|
| `signMessage` (sign-in, account proof, chat key) | `personal_sign` |
| `signTypedData` (gasless USDC transfers, permits, Gateway) | switches to the domain's chain, then `eth_signTypedData_v4` |
| send a transaction | switches to the chain (adding it if unknown), then `eth_sendTransaction`; the wallet picks nonce and fees and returns the hash |
| `signTransaction` | refused - MetaMask and most wallets won't hand back a signed transaction |

So every send path asks the account first:

- Pay, bulk pay, P2P escrow, Arc transfers: `relaySendTimed` in
  `src/lib/arcService.ts` uses `walletSendOf(account)`, then waits for the
  receipt on Arc;
- viem clients (rewards claim, merchant refunds, CCTP self-mint):
  `walletClientFor(account, chain, transport)`;
- Circle App Kit (swap, bridge, Gateway): the ethers signer's
  `sendTransaction` in `src/wallet/account.ts` hands it to the wallet;
- cancelling stuck payments needs a chosen nonce, which a wallet won't take:
  the app tells the person to use their wallet's own Speed up / Cancel.

## The pieces

| File | What |
|---|---|
| `src/wallet/external.ts` | EIP-1193 wallet → `WalletAccount`, chain switching, `walletClientFor` |
| `src/wallet/walletConnect.ts` | AppKit: chains, the menu, connect / reconnect / disconnect (lazy-loaded) |
| `src/wallet/connected.ts` | Plugs the wallet into the seams below; chat key; sign-out |
| `src/features/auth/AuthPages.tsx` | Connect wallet button, `signInWithConnectedWallet` |
| `src/components/layout/WalletReconnectBanner.tsx` | "Your wallet isn't connected - Reconnect" |

After connecting, sign-in continues as before: passcode, then username. An
address that already has a MeshPort account is recognised at the username
step.

## Seams

| What | Where | Set by |
|------|-------|--------|
| EVM signer | `src/wallet/account.ts` | `useAuthStore.getState().setWallet(address, account, 'external')` |
| Reopening after a reload | `src/lib/restoreWallet.ts` | `setWalletOpener` - AppKit reconnects the same wallet without a prompt |
| Chat encryption identity | `src/lib/chatCrypto.ts` | `setChatIdentitySource` |
| Solana wallet | `src/wallet/solana.ts` | `setSolanaWallet` - not connected yet, so Solana features stay hidden |

### Chat key

The wallet keeps its key, so the chat key is derived from a signature over a
fixed message (`chatKeyMessage`): asked for once per device, kept in
localStorage (`meshport_chatkey_v1_<address>`), forgotten at sign-out.
Standard wallets sign deterministically, so the same wallet gives the same
chat key on every device. A wallet that doesn't (some smart-contract or MPC
wallets) gets a new chat key per device, and contacts see the
"key changed" notice.

## Other

`walletSource` in the auth store is `'external' | null`. A device that still
holds an older wallet kind (`privy`, `create`, `import-seed`,
`import-privkey`) is signed out at start (`src/main.tsx`, KNOWN_SOURCES).

The app passcode (`src/lib/security.ts`) only locks the app and confirms
payments in the app's own keypad (`PinSheet`); the wallet then asks for its
own approval.
