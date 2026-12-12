// Writes public/privacy.html: the Privacy Policy as a plain page, so
// meshport.xyz/privacy reads in full without running the app (Google's OAuth
// branding review, search engines, anyone with scripts off). The text comes
// from the app's own PrivacyContent; src/lib/privacyPage.test.ts fails when
// the two differ. Run: npm run privacy:page (prints the page; the npm
// script saves it - the app's Vite setup stubs out file writing).
import { renderToStaticMarkup } from 'react-dom/server'
import { PrivacyContent } from '../src/features/profile/TermsPrivacyPage'

const body = renderToStaticMarkup(<PrivacyContent />)
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Privacy Policy - MeshPort</title>
<meta name="description" content="How MeshPort handles your data, including Google sign-in." />
<link rel="canonical" href="https://meshport.xyz/privacy" />
<link rel="icon" href="/favicon.svg" />
<style>
  :root { color-scheme: light dark; --bg:#f5f4f0; --card:#fffefa; --text:#1b1b1b; --muted:#5b5b57; --brand:#1f6b5f; --border:#e6e4dc; }
  @media (prefers-color-scheme: dark) { :root { --bg:#000; --card:#151515; --text:#f2f2f2; --muted:#a3a3a3; --brand:#5fc4ad; --border:#2a2a2a; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--muted); font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; }
  main { max-width:720px; margin:0 auto; padding:32px 20px 48px; }
  header { display:flex; align-items:center; gap:12px; margin-bottom:8px; }
  header img { width:40px; height:40px; border-radius:10px; }
  h1 { color:var(--text); font-size:26px; margin:0; }
  .lead { margin:4px 0 24px; }
  main > div > div { background:var(--card); border:1px solid var(--border); border-radius:20px; padding:18px 20px; margin-bottom:14px; }
  main > div > div > p:first-child { color:var(--text); font-weight:600; margin:0 0 8px; }
  p { margin:0 0 8px; }
  .text-text-primary { color:var(--text); font-weight:600; }
  a { color:var(--brand); }
  footer { font-size:13px; text-align:center; margin-top:24px; }
</style>
</head>
<body>
<main>
<header><img src="/favicon.svg" alt="" /><h1>MeshPort Privacy Policy</h1></header>
<p class="lead">Last updated 12 December 2026. Also in the app: Settings → Terms &amp; Privacy. <a href="/terms">Terms of Service</a> · <a href="/">Open MeshPort</a></p>
<!-- privacy-content:start -->${body}<!-- privacy-content:end -->
<footer>MeshPort · meshport.xyz</footer>
</main>
</body>
</html>
`
console.log(html)
