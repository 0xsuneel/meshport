// Signing in with Google again from the bar at the top
// (components/layout/WalletReconnectBanner.tsx), when the Circle session on
// this device has ended or is missing.

export function shortAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

/**
 * Off to Google; /auth/google brings the wallet back and returns here.
 * Returns a message to show if it couldn't start.
 */
export async function reconnectFromBanner(): Promise<string | null> {
  try {
    const { continueWithGoogle } = await import('@/features/auth/AuthPages')
    await continueWithGoogle(location.pathname + location.search)
    return null
  } catch (e) {
    return e instanceof Error && e.message ? e.message : 'Couldn’t start Google sign-in - try again.'
  }
}
