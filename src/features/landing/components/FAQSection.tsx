import { CONTROL_MOTION } from '@/lib/motion'
import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Plus } from 'lucide-react'
import { Reveal } from './Reveal'

const FAQS = [
  {
    q: 'Is MeshPort self-custodial?',
    a: 'Yes. MeshPort never holds your wallet key and cannot move your funds.',
  },
  {
    q: 'How is my wallet secured?',
    a: 'Your wallet is a Circle user-controlled wallet: its key is split between your device and Circle, so no one can sign with one half alone - and MeshPort holds neither. You open it with your Google account, and every payment is confirmed once with your MeshPort passcode (or Face ID / fingerprint).',
  },
  {
    q: 'What if I lose my phone?',
    a: 'Sign in with the same Google account on your new phone - your wallet, username and history come back. Keep your Google account secure: it is how you get your wallet back.',
  },
  {
    q: 'Are my chats private?',
    a: 'Yes. Every message, photo and file is end-to-end encrypted on your phone with its own 256-bit AES-GCM key, sealed so only your phone and the other person’s can open it (X25519). MeshPort relays it but can’t read it. Each chat key is signed by its wallet, and the app warns you if a contact’s key ever changes. Messages are deleted from our servers once delivered and live only on your phone - there’s no chat backup, so a new device shows your payment history but not old messages.',
  },
  {
    q: 'What data does MeshPort collect?',
    a: 'Only what a payments app needs: your .arc username and public wallet address, a display name and profile photo if you add them, and your payment history. MeshPort never asks for your phone number, ID or location and doesn’t store your Google email or name (Google shares them with Circle only to sign you in), never reads your chats or phone contacts, never gets your wallet key, passcode or biometrics, and has no ad or analytics trackers. Business, P2P and support details are kept only if you use those features.',
  },
  {
    q: 'What is Arc?',
    a: 'Arc is a Layer-1 blockchain built by Circle, purpose-built for stablecoin payments. USDC is Arc’s native gas token, and the network is designed for fast, low-cost, EVM-compatible transactions.',
  },
  {
    q: 'How do username payments work?',
    a: 'Every MeshPort wallet has a .arc username. Send USDC to that username instead of a long wallet address - no copying or verifying a hex string before you pay.',
  },
  {
    q: 'What assets does MeshPort support?',
    a: 'MeshPort is USDC-native, with support for EURC and cirBTC for swaps on Arc. You can also claim supported USDC sent from other chains into your Arc wallet.',
  },
  {
    q: 'How does Multichain Claim work?',
    a: 'When someone sends you USDC from a supported chain, it lands in a claimable state via Circle’s crosschain infrastructure. Multichain Claim pulls it into your Arc balance in one action.',
  },
  {
    q: 'Does MeshPort use Circle infrastructure?',
    a: 'Yes. MeshPort runs on Arc, Circle’s stablecoin-native network, and uses Circle’s tooling for crosschain USDC movement. This isn’t a claim of Circle endorsement or partnership.',
  },
  {
    q: 'How fast are Arc transactions?',
    a: 'Arc is built for sub-second finality on native transactions. Crosschain transfers take longer, since they wait on burn-and-mint confirmation from the source chain before funds are claimable.',
  },
  {
    q: 'Is the P2P marketplace safe?',
    a: 'P2P trades run through an escrow flow - funds are held until both sides confirm the trade, so neither party can walk away with the other’s money mid-trade.',
  },
  {
    q: 'Is MeshPort currently on Arc Testnet?',
    a: 'Yes. MeshPort currently runs on Arc Testnet. Balances, transfers, and assets in the app today are testnet assets, not mainnet funds.',
  },
  {
    q: 'How is my account secured?',
    a: 'A 6-digit passcode protects the app and every payment, with optional Face ID / fingerprint unlock backed by your device’s platform authenticator. Your wallet key is split between your device and Circle, so no one - not MeshPort, not Circle - can sign with it alone.',
  },
]

function FAQItem({ q, a, index }: { q: string; a: string; index: number }) {
  const [open, setOpen] = useState(false)
  return (
    <Reveal delay={index * 0.04} className="rounded-2xl bg-surface px-5">
      <button
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-4 py-5 text-left"
      >
        <span className="text-[18px] font-semibold text-text-primary">{q}</span>
        <motion.span
          animate={{ rotate: open ? 45 : 0 }}
          transition={CONTROL_MOTION}
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-brand/12 text-brand-text"
        >
          <Plus size={16} />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={CONTROL_MOTION}
            style={{ overflow: 'hidden' }}
          >
            <p className="pb-5 pr-10 text-[16px] leading-relaxed text-text-secondary">{a}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </Reveal>
  )
}

export function FAQSection() {
  return (
    <section id="faq" className="scroll-mt-24 mx-auto max-w-3xl px-5 py-20 sm:px-8 sm:py-28">
      <Reveal className="text-center">
        <h2 className="text-[30px] font-extrabold tracking-tight text-text-primary sm:text-[40px]">
          Questions, answered
        </h2>
      </Reveal>

      <div className="mt-12 flex flex-col gap-2">
        {FAQS.map((f, i) => (
          <FAQItem key={f.q} q={f.q} a={f.a} index={i} />
        ))}
      </div>
    </section>
  )
}
