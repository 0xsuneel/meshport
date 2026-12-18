// /api/circle-wallet: Circle user-controlled wallets. Its own function, so a
// signature doesn't load (or cold-start) the profile code - see _lib/circleUser.ts.
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { handleCircleWallet } from './_lib/circleUser'

export default function handler(req: VercelRequest, res: VercelResponse) {
  return handleCircleWallet(req, res)
}
