// qa-visual.mjs — QA visual real (fechamento total 17/12/2026, piso
// A84/A85/A94/A95/A96): screenshot nos 3 viewports (desktop 1440,
// tablet 768, mobile 390) com baseline PNG versionada e diff por pixel
// (visual-regression), axe-core WCAG 2.1 AA reprovando critical/serious,
// console-zero (page.on('console') + page.on('pageerror') +
// requestfailed + asset >=400 reprovando qualquer ocorrência), overflow
// horizontal zero e estados da UI testados no navegador real:
// carregando (skeleton visível com o script principal bloqueado e
// ausente após o carregamento), vazio e erro (ações reais da config
// scripts/qa-visual.json + texto esperado na tela).
// Uso: node scripts/qa-visual.mjs [--update-baseline]
//      node scripts/qa-visual.mjs --url http://127.0.0.1:3000/
// Baseline só muda com --update-baseline e revisão visual registrada.
// Determinismo runner×local: hide-scrollbars, font-render-hinting=none,
// disable-lcd-text, escala 1, animações desligadas, canvas mascarado
// (WebGL não determinístico), fonts.ready — mesmo endurecimento da
// elevação onda 7/10. Teto de diff cross-env na config (ratchet A81).
import { execSync } from "node:child_process";
import { createServer } from "node:http";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const cfg = JSON.parse(readFileSync(join(raiz, "scripts", "qa-visual.json"), "utf8"));
const requireTools = createRequire(join(raiz, cfg.toolsDir || ".", "package.json"));
const { chromium } = requireTools("playwright-core");
const { PNG } = requireTools("pngjs");
const base = opt("--base", cfg.base || "/");
const baselineDir = join(raiz, cfg.baselineDir || "tests/visual-baselines");
const VIEWPORTS = [
  { nome: "desktop", width: 1440, height: 900 },
  { nome: "tablet", width: 768, height: 1024 },
  { nome: "mobile", width: 390, height: 844 },
];

let servidor = null;
let url = opt("--url", null);
if (!url) {
  const dir = join(raiz, opt("--dir", cfg.dir || "dist"));
  const entry = cfg.entry || "index.html";
  if (!existsSync(join(dir, entry))) {
    console.error(`ERRO: ${dir}/${entry} não existe (rode o build antes).`);
    process.exit(2);
  }
  const tipos = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".csv": "text/csv", ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm", ".txt": "text/plain" };
  servidor = createServer((req, res) => {
    let caminho = decodeURIComponent((req.url || "/").split("?")[0]);
    if (base !== "/" && caminho.startsWith(base)) caminho = "/" + caminho.slice(base.length);
    if (caminho === "/") caminho = "/" + entry;
    const arquivo = normalize(join(dir, caminho));
    // Sem TOCTOU (CodeQL js/file-system-race): abre uma vez, lê do descritor.
    let dados = null;
    if (arquivo.startsWith(dir)) {
      let fd;
      try {
        fd = openSync(arquivo, "r");
        if (fstatSync(fd).isFile()) dados = readFileSync(fd);
      } catch { dados = null; } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
    if (dados === null) {
      if (extname(caminho) && extname(caminho) !== ".html") { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(readFileSync(join(dir, entry)));
      return;
    }
    res.writeHead(200, { "content-type": tipos[extname(arquivo)] ?? "application/octet-stream" });
    res.end(dados);
  });
  await new Promise((r) => servidor.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${servidor.address().port}${base}`;
}

function findChrome() {
  for (const env of [process.env.CHROME_PATH, process.env.CHROMIUM_EXECUTABLE]) {
    if (env && existsSync(env)) return env;
  }
  const cache = join(homedir(), ".cache", "ms-playwright");
  try {
    for (const entry of readdirSync(cache).sort().reverse()) {
      for (const rel of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/chrome", "chrome-linux64/chrome"]) {
        const p = join(cache, entry, rel);
        if (existsSync(p)) return p;
      }
    }
  } catch { /* cache ausente */ }
  for (const name of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"]) {
    try {
      const found = execSync(`command -v ${name}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (found) return found;
    } catch { /* próximo */ }
  }
  return null;
}
const executablePath = findChrome();
if (!executablePath) { console.error("ERRO: nenhum Chrome/Chromium encontrado."); servidor?.close(); process.exit(2); }
const axeSource = readFileSync(join(raiz, cfg.toolsDir || ".", "node_modules", "axe-core", "axe.min.js"), "utf8");
const browser = await chromium.launch({
  executablePath,
  args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--hide-scrollbars", "--font-render-hinting=none", "--disable-lcd-text", "--force-device-scale-factor=1"],
});
let falhas = 0;
const falhar = (msg) => { console.error(`FALHA: ${msg}`); falhas += 1; };

async function aplicarMocks(page) {
  for (const mock of cfg.mocks || []) {
    await page.route(new RegExp(mock.padrao), (route) =>
      route.fulfill({ status: mock.status ?? 200, contentType: "application/json", body: JSON.stringify(mock.json ?? {}) }));
  }
}
async function executarAcoes(page, acoes) {
  for (const acao of acoes || []) {
    if (acao.hash) await page.goto(url.replace(/#.*$/, "") + acao.hash, { waitUntil: "load", timeout: 30000 });
    else if (acao.preencher) await page.fill(acao.preencher[0], String(acao.preencher[1]));
    else if (acao.selecionar) await page.selectOption(acao.selecionar[0], String(acao.selecionar[1]));
    else if (acao.clicar) await page.click(acao.clicar);
    else if (acao.tecla) await page.keyboard.press(acao.tecla);
    else if (acao.esperar) await page.waitForTimeout(acao.esperar);
    await page.waitForTimeout(250);
  }
}
async function esperarTexto(page, texto, timeout = 10000) {
  await page.waitForFunction(
    (t) => document.body && document.body.textContent.toLowerCase().includes(t.toLowerCase()),
    texto, { timeout });
}

try {
  // --- Estado carregando: skeleton real antes do script principal ---
  if (cfg.estados?.bloquear?.length) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await aplicarMocks(page);
    for (const padrao of cfg.estados.bloquear) {
      await page.route(new RegExp(padrao), (route) => route.abort());
    }
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(600);
    const carregando = await page.evaluate(() => {
      const el = document.querySelector('[data-estado="carregando"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { texto: el.textContent.trim().slice(0, 80), visivel: r.width > 0 && r.height > 0, role: el.getAttribute("role") };
    });
    if (!carregando?.visivel) falhar(`estado carregando: skeleton [data-estado=carregando] não visível com script bloqueado (${JSON.stringify(carregando)})`);
    else console.log(`estado carregando: skeleton visível ("${carregando.texto}", role=${carregando.role})`);
    await page.close();
  }

  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, colorScheme: cfg.colorScheme || "light", reducedMotion: "reduce", bypassCSP: true });
    const page = await ctx.newPage();
    const consoleMsgs = [];
    page.on("console", (m) => { const t = m.text(); if (cfg.ignorarConsolePadrao && new RegExp(cfg.ignorarConsolePadrao).test(t)) return; consoleMsgs.push(`console.${m.type()}: ${t}`); });
    page.on("pageerror", (e) => consoleMsgs.push(`pageerror: ${e.message}`));
    page.on("requestfailed", (r) => consoleMsgs.push(`requestfailed: ${r.url()} ${r.failure()?.errorText || ""}`));
    page.on("response", (r) => {
      if (r.status() >= 400 && !(cfg.ignorarStatus || []).some((p) => new RegExp(p).test(r.url()))) {
        consoleMsgs.push(`http ${r.status()}: ${r.url()}`);
      }
    });
    await aplicarMocks(page);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (cfg.esperarTexto) {
      try { await esperarTexto(page, cfg.esperarTexto, 30000); }
      catch { await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 }); await esperarTexto(page, cfg.esperarTexto, 60000); }
    }
    await page.waitForTimeout(cfg.settleMs ?? 800);
    const aindaCarregando = await page.evaluate(() => {
      const el = document.querySelector('[data-estado="carregando"]');
      return el ? el.getBoundingClientRect().height > 0 : false;
    });
    if (aindaCarregando) falhar(`${vp.nome}: estado carregando ainda visível após o carregamento`);
    await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}canvas{visibility:hidden!important}html{scrollbar-width:none!important}::-webkit-scrollbar{display:none!important}" });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`${vp.nome} ${vp.width}x${vp.height}: overflow horizontal ${overflow}px`);
    if (overflow > 1) falhar(`${vp.nome}: overflow horizontal de ${overflow}px (sobreposição/corte)`);

    await page.evaluate(axeSource);
    const violacoes = await page.evaluate(async () => {
      const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, ajuda: v.help }));
    });
    const graves = violacoes.filter((v) => v.impact === "serious" || v.impact === "critical");
    console.log(`${vp.nome}: axe violações=${violacoes.length} critical/serious=${graves.length}`);
    for (const v of violacoes) console.log(`  [${v.impact}] ${v.id} (${v.nodes} nós) ${v.ajuda}`);
    if (graves.length > 0) falhar(`${vp.nome}: axe com ${graves.length} violação(ões) critical/serious`);

    const shot = await page.screenshot({ type: "png", animations: "disabled" });
    // Screenshot real sempre salvo p/ revisão/artefato do CI (baseline
    // cross-env: fontes de sistema diferem runner×local; o artefato é a
    // prova do que o CI viu, nunca entra no repo).
    mkdirSync(join(raiz, "qa-visual-actual"), { recursive: true });
    writeFileSync(join(raiz, "qa-visual-actual", `${vp.nome}.png`), shot);
    const baselinePath = join(baselineDir, `${vp.nome}.png`);
    if (args.includes("--update-baseline")) {
      mkdirSync(baselineDir, { recursive: true });
      writeFileSync(baselinePath, shot);
      console.log(`${vp.nome}: visual-regression baseline atualizada (${shot.length} bytes) — revisão visual registrada`);
    } else if (!existsSync(baselinePath)) {
      falhar(`${vp.nome}: baseline visual ausente em ${baselinePath} (rode --update-baseline com revisão)`);
    } else {
      const expected = PNG.sync.read(readFileSync(baselinePath));
      const actual = PNG.sync.read(shot);
      if (expected.width !== actual.width || expected.height !== actual.height) {
        falhar(`${vp.nome}: screenshot ${actual.width}x${actual.height} != baseline ${expected.width}x${expected.height}`);
      } else {
        let diff = 0;
        for (let i = 0; i < expected.data.length; i += 4) {
          if (Math.abs(expected.data[i] - actual.data[i]) > 16 || Math.abs(expected.data[i + 1] - actual.data[i + 1]) > 16 || Math.abs(expected.data[i + 2] - actual.data[i + 2]) > 16) diff++;
        }
        const ratio = diff / (expected.width * expected.height);
        console.log(`${vp.nome}: visual-regression diff ${(ratio * 100).toFixed(3)}% (máx ${((cfg.maxDiffRatio ?? 0.045) * 100).toFixed(1)}%)`);
        if (ratio > (cfg.maxDiffRatio ?? 0.045)) falhar(`${vp.nome}: diff visual acima do teto`);
      }
    }
    if (consoleMsgs.length) {
      for (const m of consoleMsgs) console.error(`  ${vp.nome} ${m}`);
      falhar(`${vp.nome}: console-zero violado (${consoleMsgs.length} mensagem(ns))`);
    } else console.log(`${vp.nome}: console-zero limpo`);
    await ctx.close();
    await new Promise((r) => setTimeout(r, 500));
  }

  // --- Estados vazio e erro: ações reais na UI ---
  for (const nome of ["vazio", "erro"]) {
    const estado = cfg.estados?.[nome];
    if (!estado) continue;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", bypassCSP: true });
    const msgs = [];
    page.on("pageerror", (e) => msgs.push(e.message));
    await aplicarMocks(page);
    if (estado.mocks) {
      for (const mock of estado.mocks) {
        await page.route(new RegExp(mock.padrao), (route) =>
          route.fulfill({ status: mock.status ?? 200, contentType: "application/json", body: JSON.stringify(mock.json ?? {}) }));
      }
    }
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(cfg.settleMs ?? 800);
    try {
      await executarAcoes(page, estado.acoes);
      if (estado.esperarSeletor) await page.waitForSelector(estado.esperarSeletor, { state: "visible", timeout: 10000 });
      if (estado.esperarTexto) await esperarTexto(page, estado.esperarTexto, 60000);
      console.log(`estado ${nome}: ok (${estado.esperarTexto || estado.esperarSeletor})`);
    } catch (e) {
      falhar(`estado ${nome}: esperado "${estado.esperarTexto || estado.esperarSeletor}" não apareceu (${e.message.split("\n")[0]})`);
    }
    if (msgs.length) falhar(`estado ${nome}: pageerror ${msgs.join("; ")}`);
    await page.close();
  }
} finally { await browser.close(); servidor?.close(); }
if (falhas > 0) { console.error(`QA VISUAL NÃO PASSA: ${falhas} falha(s).`); process.exit(1); }
console.log("OK: qa-visual 3 viewports (desktop/tablet/mobile), axe sem critical/serious, visual-regression dentro do teto, console-zero, estados carregando/vazio/erro.");
