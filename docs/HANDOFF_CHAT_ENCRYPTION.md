# Handoff: chat encryption - remaining fixes

Repo `0xsuneel/meshport`. Latest work is on `main` (commit b8b2aada) and on
branch `claude/hopeful-keller-3y5bm5`. Supabase project `cvvpzfvzweszuuxvaayb`.
Vercel deploys `main` to production automatically (~4 min).

## How the owner works
- Build the change, run `npx tsc --noEmit -p .`, `npx eslint <files>`, `npx vitest run`.
- Commit to the working branch and push it. Push to `main` only when the owner says "Push",
  fast-forward only:
  `git fetch origin main -q && git merge-base --is-ancestor origin/main HEAD && git push -q origin HEAD:main`
- Ask before production actions (DB migrations on the live project, edge-function deploys).
- No pull requests unless asked.

## Root cause (already diagnosed)
Chat keys are X25519 keys whose seed comes from a **wallet signature**
(`src/wallet/circleWallet.ts` → `chatSeedFor`, message `chatKeyMessage`).
Circle user-controlled wallets sign with 2-of-2 MPC, so the signature - and
therefore the chat key - is **different on every new sign-in / device**. The
seed is also deleted on sign-out (`forgetChatKeys`). Every new sign-in
publishes a new `users.chat_public_key` (+ `chat_key_sig`, wallet-signed) via
`ensureChatKeysReady` in `src/lib/chatCrypto.ts`.

## Already fixed (b8b2aada)
1. `checkPinned` (`src/lib/chatCrypto.ts`): a new key signed by the **same wallet**
   is accepted silently; the "security info changed" banner and Pay hold now
   only happen when the contact's **wallet address** changes.
2. `loadConversationKey`: the recipient's current key is fetched before sealing;
   the remembered copy (`cachedPub`) is used only when the lookup fails (offline).

## Still broken
1. A message waiting on the server, sealed (`e2e:v2`) for the recipient's OLD key,
   shows "🔒 Encrypted message - unable to decrypt on this device" after they sign in again.
2. That locked message still gets a `delivered` signal (`src/lib/chatMailbox.ts`),
   and the server deletes delivered messages → lost forever. The DB guard
   `messages_edit_guard` (migration `20261003150000_messages_reseal_waiting.sql`)
   only lets a sender re-seal `e2e:q2:` → `e2e:v2:`, so nothing can repair it.
3. Two devices signed in at once: only the last-published key works; the other
   device sees new messages locked.
4. A small race if the recipient re-signs-in while a message is being sealed.
5. Photos/files (`[IMAGE-E:v2.…]`, `[FILE-E:name:v2.…]`) - same issue.

## Plan (recommended order)

### A. Self-healing (keeps E2E, small)
- Receiver: in ChatPage / chatMailbox, do NOT send `delivered`/`read` for a
  v2 message whose header's `rpk` (2nd '.'-part after `e2e:v2:`) is not this
  device's current key (`decryptText` returns `LOCKED_TEXT`). Leave it on the server.
- Sender: extend `resealWaitingMessages` (runs from AppLayout on start/unlock/
  every few minutes) to also pick up own **undelivered** `e2e:v2:` messages whose
  `rpk` ≠ the recipient's current verified key, and re-wrap them with
  `rewrapHeader` (+ media markers, as `resealWaiting` does) for the new key.
- DB: new migration updating `messages_edit_guard` to also allow the sender
  `e2e:v2:` → `e2e:v2:` while `delivered_at is null`. Apply live only after the
  owner approves.
- Tests in `src/lib/chatCrypto.test.ts`.

### B. Stable chat key across devices (fixes 1-5, keeps E2E)
Back up the chat seed encrypted under a secret only the user has - WebAuthn
passkey PRF extension (deterministic, synced passkeys) or a chat PIN
(Argon2/PBKDF2). Store the ciphertext on the user's row (RLS: own row only).
On a new device: unlock the backup instead of making a new seed; only make a
new seed when no backup exists. Needs owner's choice: passkey vs PIN.

### Not recommended
- Server-held plain key backup: simplest, but MeshPort could read chats (not true E2E).
- Per-device keys (WhatsApp multi-device): most robust, large rework.

## Key files
- `src/lib/chatCrypto.ts` - formats (`e2e:v2:` / `e2e:q2:` / `e2e:v1:`), keys, pinning, reseal
- `src/lib/chatWrap.ts` - wrap/unwrap of per-message keys
- `src/wallet/circleWallet.ts` - chat seed from Circle signature
- `src/lib/chatMailbox.ts` - delivered/read/delete signals
- `src/features/chat/ChatPage.tsx` - conversation key, decrypt, identity banner
- `src/lib/localChat.ts` - device-only message store
