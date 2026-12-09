// src/wallet/index.ts
//
// The app's wallet API: what the rest of the app may know about a wallet,
// whichever wallet holds the key. Today that is a connected wallet
// (MetaMask, OKX, any WalletConnect wallet - external.ts, walletConnect.ts);
// until one hands the app a signer through useAuthStore().setWallet, every
// signing path reports that the wallet isn't connected.

export { externalWalletAccount, externalWalletOf, walletSendOf, walletClientFor, SEND_ONLY_MESSAGE, type Eip1193Provider, type ExternalWallet, type WalletSendTx, type AddChainParams, type ChainParamsLookup } from './external'
export { asWalletAccount, quoteAccount, isWalletAccount, toEthersSigner, createWalletAdapter, usableNonce, type WalletAccount } from './account'

/** Raised wherever a signature is needed and no wallet is connected. */
export class NoWalletError extends Error {
  constructor(message = 'No wallet is connected yet.') { super(message); this.name = 'NoWalletError' }
}
