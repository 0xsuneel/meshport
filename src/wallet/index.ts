// src/wallet/index.ts
//
// The app's wallet API: what the rest of the app may know about a wallet,
// whichever wallet holds the key. Today that is a Circle user-controlled
// wallet, opened with Google (circle.ts, circleWallet.ts); until it hands the
// app a signer through useAuthStore().setWallet, every signing path reports
// that the wallet isn't connected.

export { asWalletAccount, quoteAccount, isWalletAccount, toEthersSigner, createWalletAdapter, usableNonce, type WalletAccount } from './account'

/** Raised wherever a signature is needed and no wallet is connected. */
export class NoWalletError extends Error {
  constructor(message = 'No wallet is connected yet.') { super(message); this.name = 'NoWalletError' }
}
