// Draws the sample images (all original art) and saves them as ordinary pixel files.
// Run: node tools/make-samples.mjs   (needs Playwright with Chromium)
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');

const ray = (n, r0, r1, w, fill) => Array.from({ length: n }, (_, i) => `<path d="M-${w} ${-r0}L0 ${-r1}L${w} ${-r0}Z" fill="${fill}" transform="rotate(${(i * 360) / n})"/>`).join('');
const art = {
  'lighthouse.png': [360, 360, `<rect width="360" height="360" fill="#fff"/><circle cx="180" cy="180" r="165" fill="#123c4a"/><circle cx="180" cy="180" r="150" fill="#f7e9c8"/><circle cx="180" cy="180" r="140" fill="#2f8f9d"/>
    <path d="M196 122L318 158A140 140 0 0 0 308 122Z" fill="#ffd45c"/><path d="M164 122L42 158A140 140 0 0 1 52 122Z" fill="#ffd45c"/>
    <path d="M160 140H200L212 268H148Z" fill="#fff"/><path d="M157.200 170H202.800L205.600 200H154.400Z" fill="#d8433b"/><path d="M151.600 230H208.400L213 272H147Z" fill="#d8433b"/>
    <rect x="152" y="130" width="56" height="10" rx="3" fill="#123c4a"/><rect x="164" y="104" width="32" height="26" fill="#ffd45c"/><path d="M158 104L180 82L202 104Z" fill="#d8433b"/>
    <path d="M52 238Q84 218 116 238T180 262T244 246T312 230A140 140 0 0 1 48 230Z" fill="#123c4a"/><path d="M66 262Q100 246 134 264T206 280T294 262" fill="none" stroke="#f7e9c8" stroke-width="6" stroke-linecap="round"/>`],
  'teapot.png': [340, 280, `<rect width="340" height="280" fill="#ffe3d3"/><ellipse cx="168" cy="236" rx="104" ry="12" fill="#efb9a0"/>
    <path d="M238 128C300 96 312 190 236 200" fill="none" stroke="#7a2e5d" stroke-width="16"/><path d="M96 180C60 176 62 118 28 112L52 98C88 104 84 140 104 142Z" fill="#7a2e5d"/>
    <path d="M84 158C84 104 120 92 168 92S252 104 252 158S214 232 168 232S84 212 84 158Z" fill="#b5437f"/><path d="M86 150H250Q252 172 246 188H90Q84 172 86 150Z" fill="#ffcf56"/>
    <circle cx="118" cy="169" r="9" fill="#7a2e5d"/><circle cx="151" cy="169" r="9" fill="#7a2e5d"/><circle cx="184" cy="169" r="9" fill="#7a2e5d"/><circle cx="217" cy="169" r="9" fill="#7a2e5d"/>
    <path d="M122 92Q168 62 214 92Z" fill="#7a2e5d"/><circle cx="168" cy="66" r="11" fill="#ffcf56"/>`],
  'cactus.png': [260, 320, `<path d="M60 244H200L186 306H74Z" fill="#c65f3a"/><rect x="50" y="228" width="160" height="26" rx="8" fill="#e07b4f"/>
    <path d="M100 228V84A30 30 0 0 1 160 84V228Z" fill="#2f9e6d"/><path d="M100 178H76A28 28 0 0 1 48 150V128A13 13 0 0 1 74 128V146Q74 152 80 152H100Z" fill="#2f9e6d"/><path d="M160 156H180Q186 156 186 150V112A13 13 0 0 1 212 112V154A28 28 0 0 1 184 182H160Z" fill="#2f9e6d"/>
    <path d="M118 92V212M142 92V212" stroke="#1c6b4a" stroke-width="5" stroke-linecap="round"/><g transform="translate(130 48)">${ray(6, 4, 24, 9, '#f0567f')}<circle r="8" fill="#ffd45c"/></g>`],
  'paper-plane.png': [360, 260, `<rect width="360" height="260" fill="#fff"/><g fill="none" stroke="#1b1b1f" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"><path d="M320 40L96 118L168 148L320 40L204 214L168 148"/><path d="M168 148L172 206L192 190"/><path d="M36 214C70 250 118 226 104 198S56 186 78 222" stroke-dasharray="1 0"/><path d="M130 236Q148 232 156 220"/></g>`],
  'tiles.png': [320, 320, (() => { let s = '<rect width="320" height="320" fill="#f2efe6"/>'; const c = ['#e4572e', '#17255a', '#76b041', '#ffc914']; for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const k = (x * 3 + y * 5) % 4, t = (x + y * 2) % 4, a = c[k], b = c[(k + 1) % 4]; s += `<g transform="translate(${x * 80} ${y * 80}) rotate(${t * 90} 40 40)">${[`<rect width="80" height="80" fill="${a}"/><circle cx="40" cy="40" r="26" fill="${b}"/>`, `<path d="M0 0H80A80 80 0 0 1 0 80Z" fill="${a}"/>`, `<path d="M0 0H80L0 80Z" fill="${a}"/><path d="M80 80V40A40 40 0 0 0 40 80Z" fill="${b}"/>`, `<rect width="80" height="80" fill="${b}"/><path d="M0 40A40 40 0 0 1 80 40Z" fill="${a}"/><path d="M0 80A40 40 0 0 1 80 80Z" fill="${a}"/>`][(x + y) % 4]}</g>`; } return s; })()],
  'dunes.jpg': [420, 280, `<defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#34306b"/><stop offset=".55" stop-color="#d9647a"/><stop offset="1" stop-color="#ffc98a"/></linearGradient><linearGradient id="d" x2="1" y2="1"><stop stop-color="#e98f4f"/><stop offset="1" stop-color="#8d3f3c"/></linearGradient></defs><rect width="420" height="280" fill="url(#s)"/><circle cx="292" cy="112" r="34" fill="#fff0c9"/><path d="M0 176Q90 128 190 178T420 160V280H0Z" fill="#a84f50"/><path d="M0 214Q120 150 230 214T420 208V280H0Z" fill="url(#d)"/><path d="M0 262Q140 206 280 250T420 246V280H0Z" fill="#5a2438"/>`],
};
const browser = await chromium.launch();
for (const [name, [w, h, body]] of Object.entries(art)) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.setContent(`<style>body{margin:0;background:transparent}svg{display:block}</style><svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`);
  const jpg = name.endsWith('.jpg');
  writeFileSync(new URL(`../samples/${name}`, import.meta.url), await page.screenshot(jpg ? { type: 'jpeg', quality: 82 } : { omitBackground: true }));
  await page.close();
}
await browser.close();
