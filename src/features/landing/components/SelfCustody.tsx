import { Reveal } from './Reveal'

// How a MeshPort wallet stays yours: MeshPort never holds the key.
const POINTS = [
  { title: 'Your wallet, not ours', desc: 'MeshPort never holds your wallet key and can’t move your funds.' },
  { title: 'Locked by your passcode', desc: 'Every payment asks for your passcode (or Face ID / fingerprint once you turn it on).' },
  { title: 'Bring your own wallet', desc: 'Sign in with MetaMask, OKX, Trust, Coinbase or any WalletConnect wallet. It asks you to approve every payment.' },
  { title: 'Nothing to hand over', desc: 'MeshPort stores no private keys, no recovery passwords and no seed phrases.' },
]

const CHAT = [
  { title: 'End-to-end encrypted', desc: 'Messages are locked on your phone and only unlocked on theirs. MeshPort relays them but can’t read them - see how below.' },
  { title: 'Signed by your wallet', desc: 'Each chat key is signed by its wallet, and the app warns you if a contact’s key ever changes.' },
]

export function SelfCustody() {
  return (
    <section id="self-custody" className="scroll-mt-24 bg-surface/40">
      <div className="mx-auto grid max-w-7xl gap-12 px-5 py-20 sm:px-8 sm:py-28 lg:grid-cols-[5fr_7fr] lg:gap-16">
        <Reveal>
          <h2 className="text-[30px] font-extrabold leading-tight tracking-tight text-text-primary sm:text-[40px]">
            Your keys. Your money. Your messages.
          </h2>
          <p className="mt-5 text-[18px] leading-relaxed text-text-primary">
            Your wallet stays in your own wallet app. MeshPort never stores your key, and every payment is approved by you.
          </p>
          <p className="mt-6 text-[16px] leading-relaxed text-text-secondary">
            Connect the wallet you already use - on your computer or your phone.
          </p>
        </Reveal>

        <Reveal delay={0.05}>
          <dl className="grid grid-cols-1 gap-x-10 gap-y-8 sm:grid-cols-2">
            {[...POINTS, ...CHAT].map(p => (
              <div key={p.title}>
                <dt className="text-[18px] font-bold text-text-primary">{p.title}</dt>
                <dd className="mt-1.5 text-[16px] leading-relaxed text-text-secondary">{p.desc}</dd>
              </div>
            ))}
          </dl>
        </Reveal>
      </div>
    </section>
  )
}
