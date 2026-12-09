// Stand-in for firebase/auth inside the Circle Web SDK (see firebase-app.ts).
const unavailable = (): never => { throw new Error('Apple sign-in is not available') }
export class OAuthProvider {
  constructor(_id: string) { unavailable() }
  static credentialFromResult(): null { return null }
}
export const getAuth = unavailable
export const signInWithPopup = unavailable
export const getRedirectResult = async (): Promise<null> => null
