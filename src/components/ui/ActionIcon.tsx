import { useId } from 'react'

// ── MeshPort action icons (Home buttons, More sheet, Quick Actions, sidebar) ──
// One drawn set on a 24 grid: solid shapes with the details cut out (the $,
// the gift ribbon, the globe lines…), Pay as a rounded line plane. Each glyph
// is mask content: white = ink, black = cut-out. The mask paints one rect in
// `color`, so the icon takes any colour, cut-outs show the background.
export type ActionIconName = 'pay' | 'receive' | 'swap' | 'more' | 'bulk' | 'hub' | 'p2p' | 'rewards' | 'insights' | 'clock' | 'chat' | 'qr' | 'list' | 'wallet' | 'recover'
  | 'search' | 'mute' | 'archive' | 'block' | 'report' | 'tag' | 'nearby'

// Static markup written here (never user data).
const GLYPHS: Record<ActionIconName, string> = {
  pay: "<path d=\"M20 4.2 4.2 9.2l7.2 3.4 3.4 7.2z\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2.2\"/><path d=\"M11.4 12.6l3.8-3.8\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2.2\"/>",
  receive: "<circle cx=\"13.6\" cy=\"6.6\" r=\"5\" fill=\"#fff\"/><rect x=\"2\" y=\"13.4\" width=\"2.6\" height=\"7.4\" rx=\"1.3\" fill=\"#fff\"/><path d=\"M6.2 14.4h3.6c1 0 1.9.3 2.6.9l.3.3h2.6c.85 0 1.5.65 1.5 1.45l2.6-1.45c.8-.45 1.8-.15 2.1.7.25.65 0 1.35-.6 1.7l-5.4 3.2c-.75.45-1.6.6-2.45.45L6.2 20.2z\" fill=\"#fff\"/><path d=\"M15.05 5.1c-.3-.52-.85-.82-1.46-.82-.9 0-1.57.49-1.57 1.16 0 1.62 3.25.9 3.25 2.47 0 .68-.7 1.2-1.62 1.2-.66 0-1.25-.32-1.57-.84M13.6 3.25v.9M13.6 9.05v.9\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"1.5\"/><path d=\"M11.6 18.3h4.2\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"1.5\"/>",
  swap: "<path d=\"M4.6 11.6v-.9c0-2.5 1.9-4.2 4.5-4.2h5.6\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2.4\"/><path d=\"M14.3 2.9 19.9 6.5l-5.6 3.6z\" fill=\"#fff\" stroke=\"#fff\" stroke-width=\"1\" stroke-linejoin=\"round\" stroke-width=\"1.4\"/><path d=\"M19.4 12.4v.9c0 2.5-1.9 4.2-4.5 4.2H9.3\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2.4\"/><path d=\"M9.7 13.9 4.1 17.5l5.6 3.6z\" fill=\"#fff\" stroke=\"#fff\" stroke-width=\"1\" stroke-linejoin=\"round\" stroke-width=\"1.4\"/>",
  more: "<rect x=\"3.2\" y=\"3.2\" width=\"7.6\" height=\"7.6\" rx=\"2.2\" fill=\"#fff\"/><rect x=\"13.2\" y=\"3.2\" width=\"7.6\" height=\"7.6\" rx=\"2.2\" fill=\"#fff\"/><rect x=\"3.2\" y=\"13.2\" width=\"7.6\" height=\"7.6\" rx=\"2.2\" fill=\"#fff\"/><circle cx=\"17\" cy=\"17\" r=\"3.9\" fill=\"#fff\"/>",
  bulk: "<circle cx=\"5.3\" cy=\"9\" r=\"2.5\" fill=\"#fff\"/><circle cx=\"18.7\" cy=\"9\" r=\"2.5\" fill=\"#fff\"/><path d=\"M1.3 18.6c0-2.7 1.7-4.6 4-4.6s4 1.9 4 4.6zM14.7 18.6c0-2.7 1.7-4.6 4-4.6s4 1.9 4 4.6z\" fill=\"#fff\"/><circle cx=\"12\" cy=\"10.2\" r=\"3.2\" fill=\"#fff\" stroke=\"#000\" stroke-width=\"1.6\"/><path d=\"M6.4 20.6c0-3.6 2.4-6 5.6-6s5.6 2.4 5.6 6z\" fill=\"#fff\" stroke=\"#000\" stroke-width=\"1.6\" stroke-linejoin=\"round\"/>",
  hub: "<circle cx=\"12\" cy=\"12\" r=\"9.4\" fill=\"#fff\"/><ellipse cx=\"12\" cy=\"12\" rx=\"3.6\" ry=\"9.4\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"1.6\"/><path d=\"M3.5 8.4h17M3.5 15.6h17\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"1.6\"/>",
  p2p: "<circle cx=\"7.9\" cy=\"7.9\" r=\"3.7\" fill=\"#fff\"/><circle cx=\"16.1\" cy=\"16.1\" r=\"3.7\" fill=\"#fff\"/><path d=\"M13.6 4.4h6v6M10.4 19.6h-6v-6\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2.3\"/>",
  rewards: "<rect x=\"4\" y=\"11.6\" width=\"16\" height=\"9.2\" rx=\"1.8\" fill=\"#fff\"/><rect x=\"2.8\" y=\"7.2\" width=\"18.4\" height=\"3.6\" rx=\"1.3\" fill=\"#fff\"/><path d=\"M12 7.2C10.8 4.3 7.3 3.4 7.1 5.5 7 7 9.4 7.2 12 7.2zM12 7.2c1.2-2.9 4.7-3.8 4.9-1.7.1 1.5-2.3 1.7-4.9 1.7z\" fill=\"#fff\" stroke=\"#fff\" stroke-width=\"1\" stroke-linejoin=\"round\" stroke-width=\"1.3\"/><path d=\"M12 7.6V21.2M2 11.2h20\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"1.6\"/>",
  insights: "<rect x=\"3.6\" y=\"13\" width=\"4.4\" height=\"7.8\" rx=\"1.4\" fill=\"#fff\"/><rect x=\"9.8\" y=\"9\" width=\"4.4\" height=\"11.8\" rx=\"1.4\" fill=\"#fff\"/><rect x=\"16\" y=\"4.2\" width=\"4.4\" height=\"16.6\" rx=\"1.4\" fill=\"#fff\"/>",
  clock: "<circle cx=\"12\" cy=\"12\" r=\"9.4\" fill=\"#fff\"/><path d=\"M12 6.8v5.4l3.6 2.2\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"/>",
  qr: "<rect x=\"3\" y=\"3\" width=\"8\" height=\"8\" rx=\"2\" fill=\"#fff\"/><rect x=\"13\" y=\"3\" width=\"8\" height=\"8\" rx=\"2\" fill=\"#fff\"/><rect x=\"3\" y=\"13\" width=\"8\" height=\"8\" rx=\"2\" fill=\"#fff\"/><rect x=\"5.6\" y=\"5.6\" width=\"2.8\" height=\"2.8\" rx=\".6\" fill=\"#000\"/><rect x=\"15.6\" y=\"5.6\" width=\"2.8\" height=\"2.8\" rx=\".6\" fill=\"#000\"/><rect x=\"5.6\" y=\"15.6\" width=\"2.8\" height=\"2.8\" rx=\".6\" fill=\"#000\"/><rect x=\"13\" y=\"13\" width=\"3.4\" height=\"3.4\" rx=\".9\" fill=\"#fff\"/><rect x=\"17.6\" y=\"17.6\" width=\"3.4\" height=\"3.4\" rx=\".9\" fill=\"#fff\"/><rect x=\"17.6\" y=\"13\" width=\"3.4\" height=\"3.4\" rx=\".9\" fill=\"#fff\"/><rect x=\"13\" y=\"17.6\" width=\"3.4\" height=\"3.4\" rx=\".9\" fill=\"#fff\"/>",
  list: "<rect x=\"2.8\" y=\"3.6\" width=\"4.6\" height=\"4.6\" rx=\"1.4\" fill=\"#fff\"/><rect x=\"2.8\" y=\"9.7\" width=\"4.6\" height=\"4.6\" rx=\"1.4\" fill=\"#fff\"/><rect x=\"2.8\" y=\"15.8\" width=\"4.6\" height=\"4.6\" rx=\"1.4\" fill=\"#fff\"/><rect x=\"9.6\" y=\"4.6\" width=\"11.6\" height=\"2.6\" rx=\"1.3\" fill=\"#fff\"/><rect x=\"9.6\" y=\"10.7\" width=\"11.6\" height=\"2.6\" rx=\"1.3\" fill=\"#fff\"/><rect x=\"9.6\" y=\"16.8\" width=\"8\" height=\"2.6\" rx=\"1.3\" fill=\"#fff\"/>",
  wallet: "<path d=\"M5.4 6.2 15.2 3.1c1.1-.35 2.2.45 2.2 1.6v1.5\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"/><rect x=\"2.4\" y=\"6\" width=\"19.2\" height=\"14.6\" rx=\"3.2\" fill=\"#fff\"/><rect x=\"13.6\" y=\"10.2\" width=\"8\" height=\"6\" rx=\"2.2\" fill=\"#000\"/><circle cx=\"16.8\" cy=\"13.2\" r=\"1.3\" fill=\"#fff\"/>",
  // Recover (Multichain Hub): a circular arrow turning back.
  recover: "<path d=\"M3.6 12a8.4 8.4 0 1 0 2.5-6l-2.5 2.4\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2.4\"/><path d=\"M3.4 3.2v5.6h5.6z\" fill=\"#fff\" stroke=\"#fff\" stroke-linejoin=\"round\" stroke-width=\"1.4\"/>",
  // Profiles (6 Dec 2026): Search, Mute, Archive, Block, Report, Category.
  search: "<circle cx=\"10.4\" cy=\"10.4\" r=\"6.3\" fill=\"none\" stroke=\"#fff\" stroke-width=\"2.5\"/><path d=\"M15.2 15.2l5 5\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"2.7\"/>",
  mute: "<path d=\"M12 3c-3.6 0-6 2.7-6 6.2v3.6L4.2 16c-.4.7.1 1.5.9 1.5h13.8c.8 0 1.3-.8.9-1.5L18 12.8V9.2C18 5.7 15.6 3 12 3z\" fill=\"#fff\"/><path d=\"M9.6 19.2a2.5 2.5 0 0 0 4.8 0z\" fill=\"#fff\"/><path d=\"M3.6 3.6l16.8 16.8\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-width=\"4.6\"/><path d=\"M3.6 3.6l16.8 16.8\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"2.2\"/>",
  archive: "<rect x=\"2.6\" y=\"3.6\" width=\"18.8\" height=\"5\" rx=\"1.5\" fill=\"#fff\"/><path d=\"M4.2 10.2h15.6v8.4c0 1.2-.9 2-2 2H6.2c-1.1 0-2-.8-2-2z\" fill=\"#fff\"/><path d=\"M9.6 13.6h4.8\" fill=\"none\" stroke=\"#000\" stroke-linecap=\"round\" stroke-width=\"1.9\"/>",
  block: "<circle cx=\"12\" cy=\"12\" r=\"9.4\" fill=\"#fff\"/><circle cx=\"12\" cy=\"12\" r=\"6.2\" fill=\"#000\"/><path d=\"M7.6 16.4l8.8-8.8\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"2.6\"/>",
  report: "<path d=\"M5.6 3.4v17.4\" fill=\"none\" stroke=\"#fff\" stroke-linecap=\"round\" stroke-width=\"2.4\"/><path d=\"M6.6 4.2h11.8l-2.7 4.4 2.7 4.4H6.6z\" fill=\"#fff\" stroke=\"#fff\" stroke-linejoin=\"round\" stroke-width=\"1.2\"/>",
  tag: "<path d=\"M3.2 4.6v6.2c0 .5.2 1 .6 1.4l8.6 8.6c.8.8 2 .8 2.8 0l5.8-5.8c.8-.8.8-2 0-2.8L12.4 3.6c-.4-.4-.9-.6-1.4-.6H4.8c-.9 0-1.6.7-1.6 1.6z\" fill=\"#fff\"/><circle cx=\"7.8\" cy=\"7.8\" r=\"1.7\" fill=\"#000\"/>",
  // Nearby (7 Dec 2026): a map pin with its dot cut out.
  nearby: "<path d=\"M12 2.4c-4.2 0-7.4 3.2-7.4 7.3 0 5.3 6 10.9 6.6 11.5.45.4 1.15.4 1.6 0 .6-.6 6.6-6.2 6.6-11.5 0-4.1-3.2-7.3-7.4-7.3z\" fill=\"#fff\"/><circle cx=\"12\" cy=\"9.8\" r=\"2.7\" fill=\"#000\"/>",
  chat: "<path d=\"M12 3.2c-5 0-9 3.4-9 7.7 0 2.3 1.2 4.4 3 5.8l-.9 3.7 4.2-2.2c.85.2 1.75.3 2.7.3 5 0 9-3.4 9-7.6S17 3.2 12 3.2z\" fill=\"#fff\"/><circle cx=\"8\" cy=\"11\" r=\"1.35\" fill=\"#000\"/><circle cx=\"12\" cy=\"11\" r=\"1.35\" fill=\"#000\"/><circle cx=\"16\" cy=\"11\" r=\"1.35\" fill=\"#000\"/>",
}

export function ActionIcon({ name, size = 26, color = '#fff' }: { name: ActionIconName; size?: number; color?: string }) {
  const id = 'mpa' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" style={{ display: 'block', flexShrink: 0 }}>
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24" dangerouslySetInnerHTML={{ __html: GLYPHS[name] }} />
      <rect width="24" height="24" fill={color} mask={`url(#${id})`} />
    </svg>
  )
}
