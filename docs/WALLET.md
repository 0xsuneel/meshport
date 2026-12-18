# Wallet

People sign in with **Google**. Their wallet is a Circle **user-controlled
wallet**: the key is split between the person's device and Circle (2-of-2
MPC), so neither MeshPort nor Circle can sign with it alone, and MeshPort
never holds any part of it. There is no recovery phrase: signing in with the
same Google account on a new device brings the same wallet back.

(Before 9 Dec 2026 people connected MetaMask / OKX / WalletConnect wallets
through Reown AppKit; before 8 Dec MeshPort had a built-in wallet frame. Both
are gone. A device still signed in with either is signed out at start.)

## One wallet, every EVM chain

Each person gets one EOA of Circle's type **`EVM-TESTNET`**: the same address
on Arc and every other EVM testnet. Circle signs a raw transaction for it
(`POST /user/sign/transaction`), and MeshPort sends the signed bytes itself -
exactly as it did with keys it held, so every send path (Pay, relay, swap and
bridge through Circle App Kit, rewards, refunds, CCTP) is unchanged.
MeshPort's relayer wallet is the same type and has signed on Arc this way
since November (`api/_lib/relayerSigner.ts`).

If Circle refuses to start a new user on `EVM-TESTNET`, the server starts them
on `ARC-TESTNET` and then adds the `EVM-TESTNET` wallet (same address).

## One confirmation

Every money move asks once, in MeshPort: the passcode (or Face ID /
fingerprint). Behind that one confirmation the wallet may sign several times -
a swap's approve and swap, a settlement across chains - without any further
screen, because:

- Google sign-in has no Circle PIN;
- Circle's confirmation screens are **turned off** in the Circle console
  (Configurator → Wallet Security Settings → Confirmation UIs). If they are
  left on, everything still works, but Circle shows its own screen for each
  signature.

Circle's docs say that with its screens off the app must get the user's
consent itself. MeshPort does: no payment, swap, settlement or refund signs
without the passcode step, and the Terms say so.

The wallet enforces this too, not just the screens. `src/wallet/signingConsent.ts`
sits in front of every Circle signature and refuses one (nothing is sent to
Circle) unless the person just tapped or typed in the page (a trusted browser
event, 1 minute) or just passed the passcode / Face ID step (30 minutes, so a
move that waits on a chain can finish). A flow that keeps signing stays open
2 minutes after each signature, up to 10 minutes after the tap. App lock and
sign-out close it.

Only these sign with no step:

- MeshPort's own sign-in and chat-key messages (fixed text, move nothing);
- reviewed background jobs, each limited to the exact signature it needs
  (`backgroundSigning`): paying a finished Unified Balance withdrawal back to
  the same wallet (a transaction to the Gateway wallet contract), the P2P
  expiry sweep's cancel of that one trade, and registering the person's own
  username (`MeshPortNames` typed data).

A new silent signature has to be added there on purpose. This stops MeshPort's
own code from signing by itself; it does not stop code injected into the page.
Only Circle's confirmation screen, which runs in Circle's frame, does that.

Before any signature is used, `src/wallet/circle.ts` checks it: a signed
transaction must be exactly the one asked for and signed by this wallet; a
message or typed-data signature must recover to this wallet.

## The pieces

| File | What it does |
|---|---|
| `api/circle-wallet.ts` → `api/_lib/circleUser.ts` (`/api/circle-wallet`) | Holds `CIRCLE_API_KEY`. Device token, session refresh, wallet set-up, and the challenges for sign-transaction / sign-message / sign-typed-data. Every call carries the user's own `userToken`; it only *creates* challenges - the browser must run them with the `encryptionKey`, which never reaches the server. Same-site only, rate limited. |
| `src/wallet/circle.ts` | The Circle Web SDK (loaded only when needed), Google sign-in, wallet set-up, the `WalletAccount`, session renewal. |
| `src/wallet/circleSession.ts` | The session saved on this device (`meshport_circle_v1`). |
| `src/wallet/circleWallet.ts` | Plugs the wallet into the app at start: reopening after a reload (`setWalletOpener`), the chat key (`setChatIdentitySource`), sign-out. |
| `src/features/auth/AuthPages.tsx` | **Continue with Google** on the sign-in screen, and `/auth/google`, where Google sends the person back. |
| `src/components/layout/WalletReconnectBanner.tsx` | "Sign in with Google again" when the session on this device has ended. |
| `src/wallet/shims/*` | Small stand-ins for the SDK's Firebase (Apple sign-in only) and `jsonwebtoken` (decode only). |

The Circle session lasts 14 days and is renewed after 7 with its refresh
token. If it ends anyway, the next signature fails with "sign in with Google
again" and the bar at the top offers it; the person comes back to where they
were.

## Setup

1. **Google Cloud** → Google Auth Platform → Clients → a *Web application*
   client. Authorized redirect URI: `https://meshport.xyz/auth/google` (and
   `http://localhost:5173/auth/google` for development). Publish the app
   (Audience → Publish) so any Google account can sign in.
2. **Circle console** → Wallets → User Controlled → Configurator:
   - Authentication Methods → Social Logins → Google: the client id above.
   - Wallet Security Settings → **Confirmation UIs: off**.
   - Copy the **App ID**.
3. **Vercel** env: `VITE_CIRCLE_APP_ID`, `VITE_GOOGLE_CLIENT_ID` (both public).
   `CIRCLE_API_KEY` is already set (the relayer uses it).

The CSP (`vercel.json`) allows Circle's frame (`https://pw-auth.circle.com`);
its API calls are covered by `connect-src https:`.

## Chat key

The chat key comes from the wallet signing a fixed message once per device
(`circleWallet.ts`), kept on the device. Circle's MPC signatures may not
repeat exactly, so a second device can end up with a different chat key;
chat then publishes the newer key, and messages sealed for the older one stay
readable only where that key is.

## Seams (unchanged)

- `useAuthStore().setWallet(address, account, 'circle')` - the signer.
- `setWalletOpener` (`lib/restoreWallet.ts`) - reopen after a reload.
- `setChatIdentitySource` (`lib/chatCrypto.ts`) - the chat key.
- `WalletAccount` (`src/wallet/account.ts`) - a viem `LocalAccount`, also an
  ethers signer for Circle App Kit (`toEthersSigner`).
