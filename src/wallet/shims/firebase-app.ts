// Stand-in for firebase/app inside the Circle Web SDK (vite.config.ts alias).
// The SDK uses Firebase only for Apple sign-in, which MeshPort doesn't offer;
// the real package would add ~200 kB to the wallet download.
export class FirebaseError extends Error { code = 'unavailable' }
export function getApps(): unknown[] { return [] }
export function initializeApp(): never { throw new FirebaseError('Apple sign-in is not available') }
