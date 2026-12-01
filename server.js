require("dotenv").config();
// Fallback: lee .env manualmente por si dotenv falla con BOM (Windows)
try {
  const envContent = require("fs").readFileSync(require("path").join(__dirname, ".env"), "utf8").replace(/^﻿/, "");
  for (const line of envContent.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0 && !line.startsWith("#")) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
  }
} catch(e) {}

const express       = require("express");
const path          = require("path");
const fs            = require("fs");
const cookieSession = require("cookie-session");
const helmet        = require("helmet");
const rateLimit     = require("express-rate-limit");

const app = express();

// ── Seguridad: cabeceras HTTP ─────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false, // CSP manual más abajo si se necesita
  crossOriginEmbedderPolicy: false,
}));

// ── Rate limiting en /api/* ───────────────────────────────────────────────
app.use("/api/", rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again in a minute." },
}));

// Vercel actúa como proxy — necesario para cookies secure
app.set("trust proxy", 1);

// ── Sesión en cookie (funciona en serverless sin almacenamiento externo) ──
app.use(cookieSession({
  name: "ss_session",
  keys: [process.env.SESSION_SECRET || "supplysignal_dev_secret"],
  maxAge: 8 * 60 * 60 * 1000,  // 8 horas
  httpOnly: true,
  secure: !!process.env.VERCEL,
  sameSite: "lax",
}));

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// ── Login page ────────────────────────────────────────────────────────────
const LOGIN_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>SupplySignal — Access</title>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600&family=IBM+Plex+Sans:wght@300;400;500;600&display=swap" rel="stylesheet">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{font-family:'IBM Plex Sans',sans-serif;background:#001F5B;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px}
.card{background:#fff;width:100%;max-width:380px;padding:40px 36px 36px;box-shadow:0 20px 60px rgba(0,0,0,.3)}
.top-accent{height:4px;background:#C8962A;margin:-40px -36px 32px;width:calc(100% + 72px)}
.logo{font-family:'Playfair Display',serif;font-size:22px;font-weight:600;color:#001F5B;letter-spacing:.3px;margin-bottom:4px}
.sub{font-size:10px;font-weight:500;letter-spacing:2px;text-transform:uppercase;color:#8A95A8;margin-bottom:32px}
label{display:block;font-size:10.5px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:#4F5A6E;margin-bottom:6px}
input{width:100%;border:1px solid #CDD2DC;padding:11px 14px;font-family:inherit;font-size:13px;color:#1E2533;outline:none;margin-bottom:18px;transition:border-color .15s}
input:focus{border-color:#001F5B}
.btn{width:100%;background:#001F5B;color:#fff;border:none;padding:13px;font-family:inherit;font-size:11px;font-weight:600;letter-spacing:1.2px;text-transform:uppercase;cursor:pointer;transition:background .15s;margin-top:4px}
.btn:hover{background:#002A7A}
.err{background:#FAEAEA;border-left:3px solid #B81C1C;color:#B81C1C;font-size:12px;padding:10px 14px;margin-bottom:18px;display:none}
.err.show{display:block}
.footer{margin-top:28px;font-size:10px;color:rgba(255,255,255,.4);text-align:center;letter-spacing:.3px}
@media(max-width:420px){.card{padding:32px 24px 28px}.top-accent{margin:-32px -24px 28px;width:calc(100% + 48px)}}
</style>
</head>
<body>
<div class="card">
  <div class="top-accent"></div>
  <div class="logo">SupplySignal</div>
  <div class="sub">Research Platform</div>
  <div class="err" id="err">INVALID_MSG</div>
  <form method="POST" action="/login">
    <label>Username</label>
    <input type="text" name="username" autocomplete="username" required autofocus>
    <label>Password</label>
    <input type="password" name="password" autocomplete="current-password" required>
    <button class="btn" type="submit">Sign In</button>
  </form>
</div>
<div class="footer">For authorized use only &nbsp;·&nbsp; SupplySignal Research Platform</div>
<script>
const p = new URLSearchParams(location.search);
if(p.get('err')){const e=document.getElementById('err');e.textContent='Incorrect username or password.';e.classList.add('show');}
</script>
</body>
</html>`;

// Diagnóstico público — sin auth
app.get("/api/version", (req, res) => {
  try {
    const html = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
    res.json({ hasTradeLog: html.includes("Trade Log"), indexSize: html.length, dirname: __dirname });
  } catch(e) {
    res.json({ error: e.message, dirname: __dirname });
  }
});

app.get("/login", (req, res) => {
  if (req.session.auth) return res.redirect("/");
  res.send(LOGIN_HTML);
});

app.post("/login", (req, res) => {
  const { username, password } = req.body;
  const validUser = process.env.AUTH_USER || "admin";
  const validPass = process.env.AUTH_PASS || "changeme";
  if (username === validUser && password === validPass) {
    req.session.auth = true;
    return res.redirect("/");
  }
  res.redirect("/login?err=1");
});

app.get("/logout", (req, res) => {
  req.session = null;
  res.redirect("/login");
});

// ── Middleware de autenticación ───────────────────────────────────────────
function requireAuth(req, res, next) {
  if (req.session.auth) return next();
  // Permitir endpoints del bot con Bearer token
  if (req.path.startsWith("/api/bot/")) {
    const secret = process.env.BOT_SECRET || "supplysignal_bot";
    const auth   = req.headers["authorization"] || "";
    if (auth === `Bearer ${secret}`) return next();
  }
  if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Unauthorized" });
  res.redirect("/login");
}

app.use(requireAuth);

// ── Archivos estáticos (solo tras autenticación) ──────────────────────────
// index.html: ruta explícita para garantizar que Vercel sirve siempre la versión desplegada
const INDEX_HTML = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
const INDEX_HAS_TRADELOG = INDEX_HTML.includes("Trade Log");

// Diagnóstico temporal — eliminar después
app.get("/api/version", (req, res) => {
  res.json({
    hasTradeLog: INDEX_HAS_TRADELOG,
    indexSize: INDEX_HTML.length,
    navSnippet: INDEX_HTML.slice(INDEX_HTML.indexOf("<nav>"), INDEX_HTML.indexOf("</nav>") + 6),
  });
});

app.get("/", (req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(INDEX_HTML);
});

// Resto de archivos estáticos (PDFs, imágenes, etc.)
app.use(express.static(path.join(__dirname, "public"), {
  setHeaders(res, filePath) {
    if (filePath.endsWith(".html")) {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
    }
  },
}));

// ── Configuración ─────────────────────────────────────────────────────────
const UMBRAL_SHOCK       = 3;        // % variación diaria para activar señal
const INTERVALO_PRECIOS  = 60_000;   // refresca precios cada 1 minuto
const INTERVALO_SENALES  = 3_600_000;// recalcula señales cada 1 hora
const UA = "Mozilla/5.0 (SupplySignal research@supplysignal.com)";

const pares = JSON.parse(fs.readFileSync(path.join(__dirname, "pares.json"), "utf8")).pares;

// Extrae todos los tickers únicos (clientes + proveedores con ticker válido)
const todosLosTickers = [...new Set([
  ...pares.map(p => p.cliente),
  ...pares.filter(p => p.proveedor).map(p => p.proveedor),
])].filter(t => t && t.length > 0);

// ── Estado en memoria ─────────────────────────────────────────────────────
let preciosVivos   = {};   // { AAPL: { precio, variacionPct, ultimaActualizacion } }
let cacheSenales   = null;
let ultimaRefreshSenales = 0;

// ── Yahoo Finance: precio actual (quote en tiempo real o retardado 15min) ─
async function fetchPrecio(ticker) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=1d&interval=1m`;
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`Yahoo ${r.status}`);
  const data   = await r.json();
  const result = data.chart?.result?.[0];
  if (!result) throw new Error("Sin resultado");

  const meta   = result.meta;
  const precio = meta.regularMarketPrice ?? meta.chartPreviousClose;
  const cierre = meta.chartPreviousClose  ?? meta.previousClose;
  const variacionPct = cierre ? ((precio - cierre) / cierre) * 100 : 0;

  return {
    precio:         Math.round(precio * 100) / 100,
    cierre:         Math.round(cierre * 100) / 100,
    variacionPct:   Math.round(variacionPct * 1000) / 1000,
    nombre:         meta.shortName || meta.longName || ticker,
    moneda:         meta.currency || "USD",
    marketState:    meta.marketState || "UNKNOWN",
    ultimaActualizacion: new Date().toISOString(),
  };
}

// ── Actualiza todos los precios (se llama cada minuto) ────────────────────
async function actualizarPrecios() {
  const ahora = new Date().toLocaleTimeString("es-ES");
  process.stdout.write(`\r[${ahora}] Actualizando ${todosLosTickers.length} tickers...`);

  for (const ticker of todosLosTickers) {
    try {
      preciosVivos[ticker] = await fetchPrecio(ticker);
    } catch (e) {
      // mantiene el precio anterior si falla
      if (!preciosVivos[ticker]) {
        preciosVivos[ticker] = { precio: null, variacionPct: null, error: e.message, ultimaActualizacion: new Date().toISOString() };
      }
    }
    await new Promise(r => setTimeout(r, 120)); // 120ms entre peticiones
  }
  process.stdout.write(`  OK\n`);
}

// ── Recalcula señales a partir de preciosVivos (se llama cada hora) ───────
function calcularSenales() {
  const senales = [];

  for (const par of pares) {
    if (!par.proveedor) continue;
    const datosCli  = preciosVivos[par.cliente];
    const datosProv = preciosVivos[par.proveedor];
    if (!datosCli || datosCli.variacionPct === null) continue;

    const shock = Math.abs(datosCli.variacionPct) >= UMBRAL_SHOCK;
    if (!shock) continue;

    const direccion  = datosCli.variacionPct > 0 ? "BUY" : "SELL";
    const puntuacion = Math.round(Math.abs(datosCli.variacionPct) * par.dependencia) / 10;

    senales.push({
      accion:          direccion,
      proveedor:       par.proveedor,
      proveedorNombre: par.proveedorNombre,
      cliente:         par.cliente,
      clienteNombre:   par.clienteNombre,
      variacionCliente:Math.round(datosCli.variacionPct * 100) / 100,
      precioProveedor: datosProv?.precio ?? null,
      variacionProveedor: datosProv?.variacionPct ?? null,
      dependencia:     par.dependencia,
      lag:             par.lag,
      puntuacion,
      fuente:          par.fuente || "Manual",
      explicacion:
        direccion === "BUY"
          ? `${par.clienteNombre} is up ${datosCli.variacionPct.toFixed(1)}% today. ${par.proveedorNombre} derives ~${par.dependencia}% of its revenue from ${par.clienteNombre} and historically reacts with a ${par.lag}-day lag.`
          : `${par.clienteNombre} is down ${Math.abs(datosCli.variacionPct).toFixed(1)}% today. ${par.proveedorNombre} (~${par.dependencia}% of revenue tied to ${par.clienteNombre}) may follow lower over the next ${par.lag} days.`,
    });
  }

  senales.sort((a, b) => b.puntuacion - a.puntuacion);
  cacheSenales = {
    generadoEn:  new Date().toISOString(),
    umbralShock: UMBRAL_SHOCK,
    senales,
    errores: [],
  };
  ultimaRefreshSenales = Date.now();
  if (senales.length > 0) {
    console.log(`[Señales] ${senales.length} señal(es) activa(s) a las ${new Date().toLocaleTimeString("es-ES")}`);
  }
  // Genera informe automáticamente tras cada recálculo de señales
  generarInformeBackground();
}

// Estado del informe: { generadoEn, disponible, url }
let estadoInforme = { generadoEn: null, disponible: false, url: null };

function generarInformeBackground() {
  const { spawn } = require("child_process");
  const proc = spawn("python", [path.join(__dirname, "generar_informe.py")], {
    cwd: __dirname,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", d => { stderr += d; });
  proc.stdout.on("data", d => process.stdout.write(d));
  proc.on("close", code => {
    if (code === 0) {
      estadoInforme = {
        generadoEn: new Date().toISOString(),
        disponible: true,
        url: "/report/informe_senales.html",
      };
      console.log(`[Informe] Generado correctamente → output/informe_senales.html`);
    } else {
      console.error(`[Informe] Error al generar: ${stderr.slice(0, 200)}`);
    }
  });
}

// ── Arranque: primera carga y loops (solo en entorno local) ───────────────
const esVercel = !!process.env.VERCEL;

if (!esVercel) {
  (async () => {
    console.log(`Cargando precios iniciales para ${todosLosTickers.length} tickers...`);
    await actualizarPrecios();
    calcularSenales();
    console.log("✅ Precios cargados. Loops activos (precios: 1min · señales: 1h).\n");

    setInterval(async () => {
      await actualizarPrecios();
      if (Date.now() - ultimaRefreshSenales >= INTERVALO_SENALES) calcularSenales();
    }, INTERVALO_PRECIOS);

    setInterval(calcularSenales, INTERVALO_SENALES);
  })();
}

// ── Carga on-demand para Vercel (caché de 2 min) ─────────────────────────
const CACHE_TTL = 2 * 60 * 1000; // 2 minutos
let cargandoPrecios = false;

async function asegurarPrecios() {
  const yaRecientes = Date.now() - ultimaRefreshSenales < CACHE_TTL;
  if (yaRecientes || cargandoPrecios) return;
  cargandoPrecios = true;
  try {
    await actualizarPrecios();
    calcularSenales();
  } finally {
    cargandoPrecios = false;
  }
}

// ── Endpoints ─────────────────────────────────────────────────────────────

// Señales activas
app.get("/api/signals", async (req, res) => {
  await asegurarPrecios();
  if (!cacheSenales) return res.json({ generadoEn: null, umbralShock: UMBRAL_SHOCK, senales: [], errores: ["Loading initial data..."] });
  res.json(cacheSenales);
});

// Precios en vivo de todos los tickers seguidos
app.get("/api/prices", async (req, res) => {
  await asegurarPrecios();
  // Enriquece con info de los pares: qué rol tiene cada ticker
  const clientes   = new Set(pares.map(p => p.cliente));
  const resultado  = {};
  for (const [ticker, datos] of Object.entries(preciosVivos)) {
    resultado[ticker] = {
      ...datos,
      esCliente:   clientes.has(ticker),
      // suppliers de este ticker si es cliente
      suppliers: clientes.has(ticker)
        ? pares.filter(p => p.cliente === ticker && p.proveedor).map(p => ({
            ticker:      p.proveedor,
            nombre:      p.proveedorNombre,
            dependencia: p.dependencia,
            lag:         p.lag,
          }))
        : [],
    };
  }
  // Derive overall market state from any ticker (all share the same session)
  const anyTicker = Object.values(preciosVivos)[0];
  const marketState = anyTicker?.marketState || "UNKNOWN";

  res.json({
    actualizadoEn: new Date().toISOString(),
    umbralShock: UMBRAL_SHOCK,
    marketState,
    precios: resultado,
  });
});

// Endpoint para el bot Python — autenticado con BOT_SECRET (no requiere sesión)
app.get("/api/bot/prices", async (req, res) => {
  const secret = process.env.BOT_SECRET || "supplysignal_bot";
  const auth   = req.headers["authorization"] || req.query.token || "";
  if (auth !== `Bearer ${secret}` && auth !== secret)
    return res.status(401).json({ error: "Unauthorized" });
  await asegurarPrecios();
  const clientes  = new Set(pares.map(p => p.cliente));
  const resultado = {};
  for (const [ticker, datos] of Object.entries(preciosVivos)) {
    resultado[ticker] = { ...datos, esCliente: clientes.has(ticker) };
  }
  res.json({ actualizadoEn: new Date().toISOString(), precios: resultado });
});

// Estado del bot
app.get("/api/bot", (req, res) => {
  const diario = path.join(__dirname, "bot_diario.json");
  if (!fs.existsSync(diario)) return res.json({ operaciones: [], modo: "apagado" });
  res.json(JSON.parse(fs.readFileSync(diario, "utf8")));
});

// Portfolio bot: persiste en /tmp para sobrevivir reinicios serverless
const PORTFOLIO_FILE = "/tmp/bot_portfolio.json";

function leerPortfolio() {
  try {
    if (fs.existsSync(PORTFOLIO_FILE))
      return JSON.parse(fs.readFileSync(PORTFOLIO_FILE, "utf8"));
  } catch(e) {}
  return { posiciones: [], historial: [], actualizadoEn: null };
}

function escribirPortfolio(data) {
  try { fs.writeFileSync(PORTFOLIO_FILE, JSON.stringify(data), "utf8"); } catch(e) {}
}

app.post("/api/bot/portfolio", express.json(), (req, res) => {
  const secret = process.env.BOT_SECRET || "supplysignal_bot";
  const auth   = req.headers["authorization"] || "";
  if (auth !== `Bearer ${secret}`) return res.status(401).json({ error: "Unauthorized" });
  const { posiciones, historial } = req.body || {};
  if (!Array.isArray(posiciones)) return res.status(400).json({ error: "invalid" });
  const prev = leerPortfolio();
  const data = {
    posiciones,
    historial:    historial || prev.historial,
    actualizadoEn: new Date().toISOString()
  };
  escribirPortfolio(data);
  res.json({ ok: true });
});

app.get("/api/bot/portfolio", (req, res) => {
  res.json(leerPortfolio());
});

// Trade log: persiste en /tmp (mismo patrón que portfolio)
const TRADELOG_FILE = "/tmp/trade_log.json";
const MAX_LOG_ENTRIES = 500;

function leerTradeLog() {
  try {
    if (fs.existsSync(TRADELOG_FILE))
      return JSON.parse(fs.readFileSync(TRADELOG_FILE, "utf8"));
  } catch(e) {}
  return { entries: [] };
}

function escribirTradeLog(data) {
  try { fs.writeFileSync(TRADELOG_FILE, JSON.stringify(data), "utf8"); } catch(e) {}
}

app.post("/api/bot/tradelog", express.json(), (req, res) => {
  const secret = process.env.BOT_SECRET || "supplysignal_bot";
  const auth   = req.headers["authorization"] || "";
  if (auth !== `Bearer ${secret}`) return res.status(401).json({ error: "Unauthorized" });
  const entry = req.body;
  if (!entry || !entry.type) return res.status(400).json({ error: "invalid" });
  const log = leerTradeLog();
  log.entries.unshift({ ...entry, ts: new Date().toISOString() });
  if (log.entries.length > MAX_LOG_ENTRIES) log.entries = log.entries.slice(0, MAX_LOG_ENTRIES);
  escribirTradeLog(log);
  res.json({ ok: true });
});

app.get("/api/bot/tradelog", (req, res) => {
  res.json(leerTradeLog());
});

// Serie de precios intradía para gráficas (cliente + sus proveedores)
app.get("/api/chart/:ticker", async (req, res) => {
  const cliente = req.params.ticker.toUpperCase();
  if (!/^[A-Z0-9.\-]{1,10}$/.test(cliente)) return res.status(400).json({ error: "Invalid ticker" });
  const suppliers = pares
    .filter(p => p.cliente === cliente && p.proveedor)
    .map(p => ({ ticker: p.proveedor, nombre: p.proveedorNombre, dependencia: p.dependencia }));

  const todos = [{ ticker: cliente, nombre: preciosVivos[cliente]?.nombre || cliente, esCliente: true }, ...suppliers.map(s => ({ ...s, esCliente: false }))];

  async function fetchSerie(ticker) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=1d&interval=5m`;
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (!r.ok) return null;
    const data = await r.json();
    const result = data.chart?.result?.[0];
    if (!result) return null;

    const timestamps = result.timestamp || [];
    const closes     = result.indicators?.quote?.[0]?.close || [];
    const meta       = result.meta;
    const apertura   = meta.chartPreviousClose || closes.find(c => c != null);
    if (!apertura) return null;

    const puntos = timestamps
      .map((ts, i) => ({ t: ts * 1000, v: closes[i] }))
      .filter(p => p.v != null)
      .map(p => ({ t: p.t, v: Math.round(p.v * 100) / 100 }));

    return { ticker, nombre: meta.shortName || meta.longName || ticker, puntos, moneda: meta.currency || "USD", marketState: meta.marketState };
  }

  const series = [];
  for (const item of todos) {
    try {
      const serie = await fetchSerie(item.ticker);
      if (serie) series.push({ ...serie, esCliente: item.esCliente, dependencia: item.dependencia || null });
    } catch (e) { /* skip */ }
    await new Promise(r => setTimeout(r, 120));
  }

  res.json({ cliente, actualizadoEn: new Date().toISOString(), series });
});

// ── PercentageChartsBOT: cache semanal ───────────────────────────────────────
// Stores 5-day 15-min history per ticker for the 1W % change charts
let weeklyCache = {}; // { TICKER: { actualizadoEn, puntos: [{t, v}] } }

async function fetchWeeklySerie(ticker) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=5d&interval=15m`;
  const r = await fetch(url, { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`Yahoo ${r.status}`);
  const data   = await r.json();
  const result = data.chart?.result?.[0];
  if (!result) throw new Error("No result");
  const timestamps = result.timestamp || [];
  const closes     = result.indicators?.quote?.[0]?.close || [];
  const meta       = result.meta;
  // Keep only regular market hours: Mon-Fri 9:30-16:00 ET
  const isMarketHour = ts => {
    const d = new Date(ts * 1000);
    const day = d.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short" });
    if (day === "Sat" || day === "Sun") return false;
    const hhmm = parseInt(d.toLocaleString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).replace(":", ""), 10);
    return hhmm >= 930 && hhmm < 1600;
  };
  const filtered = timestamps
    .map((ts, i) => ({ t: ts * 1000, v: closes[i] }))
    .filter(p => p.v != null && isMarketHour(p.t / 1000))
    .map(p => ({ t: p.t, v: Math.round(p.v * 100) / 100 }));

  const puntos = filtered;
  return {
    ticker,
    nombre:  meta.shortName || meta.longName || ticker,
    moneda:  meta.currency || "USD",
    puntos,
    actualizadoEn: new Date().toISOString(),
  };
}

// Weekly chart for a customer + its suppliers (used by New Charts 1W mode)
app.get("/api/weekly-chart/:ticker", async (req, res) => {
  const cliente = req.params.ticker.toUpperCase();
  if (!/^[A-Z0-9.\-]{1,10}$/.test(cliente)) return res.status(400).json({ error: "Invalid ticker" });

  const suppliers = pares
    .filter(p => p.cliente === cliente && p.proveedor)
    .map(p => ({ ticker: p.proveedor, nombre: p.proveedorNombre, dependencia: p.dependencia }));
  const todos = [
    { ticker: cliente, esCliente: true, dependencia: null },
    ...suppliers.map(s => ({ ...s, esCliente: false })),
  ];

  const MAX_AGE = 10 * 60 * 1000; // 10 min
  const series  = [];
  for (const item of todos) {
    try {
      const cached = weeklyCache[item.ticker];
      const stale  = !cached || (Date.now() - new Date(cached.actualizadoEn).getTime() > MAX_AGE);
      const serie  = stale ? await fetchWeeklySerie(item.ticker) : cached;
      if (stale) weeklyCache[item.ticker] = serie;
      series.push({ ...serie, esCliente: item.esCliente, dependencia: item.dependencia });
    } catch (e) {
      if (weeklyCache[item.ticker]) series.push({ ...weeklyCache[item.ticker], esCliente: item.esCliente, dependencia: item.dependencia });
    }
    await new Promise(r => setTimeout(r, 120));
  }

  res.json({ cliente, actualizadoEn: new Date().toISOString(), series });
});

// All weekly charts in one call (used by New Charts to avoid 12 sequential requests)
app.get("/api/weekly-all", async (req, res) => {
  const clientes = [...new Set(pares.filter(p => p.proveedor).map(p => p.cliente))];

  // Collect all unique tickers needed across all clients
  const allTickers = [...new Set([
    ...clientes,
    ...pares.filter(p => p.proveedor).map(p => p.proveedor),
  ])];

  // Fetch all missing/stale tickers in parallel (with concurrency limit 4)
  const MAX_AGE = 10 * 60 * 1000;
  const needed  = allTickers.filter(t => {
    const c = weeklyCache[t];
    return !c || (Date.now() - new Date(c.actualizadoEn).getTime() > MAX_AGE);
  });

  // Parallel fetch with concurrency cap
  const CONCURRENCY = 4;
  for (let i = 0; i < needed.length; i += CONCURRENCY) {
    await Promise.all(needed.slice(i, i + CONCURRENCY).map(async t => {
      try {
        weeklyCache[t] = await fetchWeeklySerie(t);
      } catch (e) { /* keep stale cache if any */ }
    }));
  }

  // Build response grouped by client
  const result = {};
  for (const cliente of clientes) {
    const suppliers = pares
      .filter(p => p.cliente === cliente && p.proveedor)
      .map(p => ({ ticker: p.proveedor, nombre: p.proveedorNombre, dependencia: p.dependencia }));
    const todos = [
      { ticker: cliente, esCliente: true, dependencia: null },
      ...suppliers.map(s => ({ ...s, esCliente: false })),
    ];
    const series = todos
      .map(item => {
        const cached = weeklyCache[item.ticker];
        if (!cached) return null;
        return { ...cached, esCliente: item.esCliente, dependencia: item.dependencia };
      })
      .filter(Boolean);
    if (series.length) result[cliente] = series;
  }

  res.json({ actualizadoEn: new Date().toISOString(), clientes: result });
});

// PercentageChartsBOT cron: pre-fetches all tickers every 15 min during market hours
app.get("/api/cron/weekly-prices", async (req, res) => {
  const token = req.query.token || req.headers["x-vercel-cron-key"];
  if (token && token !== process.env.CRON_TOKEN && token !== "supplysignal_cron") {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const resultados = [];
  for (const ticker of todosLosTickers) {
    try {
      weeklyCache[ticker] = await fetchWeeklySerie(ticker);
      resultados.push({ ticker, ok: true, puntos: weeklyCache[ticker].puntos.length });
    } catch (e) {
      resultados.push({ ticker, ok: false, error: e.message });
    }
    await new Promise(r => setTimeout(r, 200));
  }
  res.json({ bot: "PercentageChartsBOT", actualizadoEn: new Date().toISOString(), resultados });
});

// Estado del informe (generado automáticamente con las señales)
app.get("/api/report/status", (req, res) => res.json(estadoInforme));

// Servir solo el HTML del informe (no todo el directorio output/)
app.get("/report/informe_senales.html", (req, res) => {
  const ruta = path.join(__dirname, "output", "informe_senales.html");
  if (!fs.existsSync(ruta)) return res.status(404).send("Report not yet generated.");
  res.sendFile(ruta);
});

// Briefings del agente de earnings
app.get("/api/briefings", (req, res) => {
  const ruta = path.join(__dirname, "output", "briefings.json");
  if (!fs.existsSync(ruta)) return res.json({ briefings: [], mensaje: "No briefings yet" });
  try { res.json(JSON.parse(fs.readFileSync(ruta, "utf8"))); }
  catch(e) { res.status(500).json({ error: "Failed to parse briefings" }); }
});

// Earnings calendar
app.get("/api/earnings", (req, res) => {
  const ruta = path.join(__dirname, "output", "earnings.json");
  if (!fs.existsSync(ruta)) return res.json({ earnings: [], mensaje: "No earnings data available yet." });
  try { res.json(JSON.parse(fs.readFileSync(ruta, "utf8"))); }
  catch(e) { res.status(500).json({ error: "Failed to parse earnings" }); }
});

// Correlaciones históricas
app.get("/api/correlaciones", (req, res) => {
  const ruta = path.join(__dirname, "output", "analisis_correlacion.json");
  if (!fs.existsSync(ruta)) return res.json({ datos: [], mensaje: "No correlation data available yet." });
  try { res.json({ datos: JSON.parse(fs.readFileSync(ruta, "utf8")) }); }
  catch(e) { res.status(500).json({ error: "Failed to parse correlaciones" }); }
});

// Cron endpoint — Vercel llama a esto cada noche a las 06:00 UTC
const { runBriefingAgent } = require("./briefing_agent_js");

// ── Earnings crons ────────────────────────────────────────────────────────────

function cronAuth(req) {
  const auth   = req.headers["authorization"] || req.query.token || "";
  const secret = process.env.CRON_SECRET || "supplysignal_cron";
  return auth === `Bearer ${secret}` || auth === secret;
}

// Cron 1 — Actualiza earnings.json con fechas de Yahoo + EDGAR
// Vercel lo llama a las 05:00 UTC (antes del briefing)
// También: GET /api/cron/earnings?token=supplysignal_cron
app.get("/api/cron/earnings", async (req, res) => {
  if (!cronAuth(req)) return res.status(401).json({ error: "Unauthorized" });

  res.json({ status: "started", message: "Earnings calendar update running", startedAt: new Date().toISOString() });

  try {
    const yf2    = require("yahoo-finance2");
    const yf     = new yf2.default({ suppressNotices: ["yahooSurvey"] });
    const pares  = JSON.parse(fs.readFileSync(path.join(__dirname, "pares.json"), "utf8")).pares;
    const tickers = [...new Set([
      ...pares.map(p => p.cliente).filter(Boolean),
      ...pares.map(p => p.proveedor).filter(Boolean),
    ])].sort();

    const today  = new Date(); today.setHours(0,0,0,0);
    const results = [];

    for (const ticker of tickers) {
      try {
        const modules = ["calendarEvents", "earningsHistory", "earningsTrend", "financialData", "recommendationTrend", "price"];
        const summary = await yf.quoteSummary(ticker, { modules }).catch(() => ({}));

        // ── Próxima fecha ──────────────────────────────────────────────────
        const cal   = summary.calendarEvents || {};
        const dates = cal.earnings?.earningsDate || [];
        let fechaStr = null, diasRestantes = null, callTime = null;
        if (dates.length) {
          const d = new Date(typeof dates[0] === "object" && dates[0].toISOString ? dates[0] : dates[0]);
          if (!isNaN(d) && d >= today) {
            fechaStr      = d.toISOString().slice(0, 10);
            diasRestantes = Math.round((d - today) / 86400000);
            // Yahoo devuelve 2 fechas cuando la hora exacta es TBD (rango)
            callTime = dates.length > 1 ? "TBD" : "TNS";
          }
        }

        // ── EPS estimates (calendarEvents) ─────────────────────────────────
        const epsEstimado     = cal.earnings?.earningsAverage  ?? null;
        const epsEstimadoAlto = cal.earnings?.earningsHigh     ?? null;
        const epsEstimadoBajo = cal.earnings?.earningsLow      ?? null;
        const revenueEstimado = cal.earnings?.revenueAverage   ?? null;

        // ── Historial últimos 4 trimestres ─────────────────────────────────
        const historialEPS = (summary.earningsHistory?.history || []).slice(0, 4).map(h => ({
          periodo:   h.period   ?? null,
          fecha:     h.quarter  ? new Date(h.quarter).toISOString().slice(0, 10) : null,
          estimado:  h.epsEstimate   != null ? +h.epsEstimate.toFixed(3)   : null,
          real:      h.actual        != null ? +h.actual.toFixed(3)        : null,
          sorpresa:  h.surprisePercent != null ? +( h.surprisePercent * 100).toFixed(2) : null,
        }));

        // ── Estimaciones de analistas (earningsTrend) ──────────────────────
        const trend0 = summary.earningsTrend?.trend?.[0] || {};  // current quarter
        const epsConsenso   = trend0.earningsEstimate?.avg     ?? epsEstimado;
        const revenueConsenso = trend0.revenueEstimate?.avg    ?? revenueEstimado;
        const crecimientoRevenue = trend0.revenueEstimate?.growth != null
          ? +(trend0.revenueEstimate.growth * 100).toFixed(1) : null;
        const crecimientoEPS = trend0.earningsEstimate?.growth != null
          ? +(trend0.earningsEstimate.growth * 100).toFixed(1) : null;
        const numAnalistas = trend0.earningsEstimate?.numberOfAnalysts ?? null;

        // ── Analistas (financialData + recommendationTrend) ────────────────
        const fin = summary.financialData || {};
        const rec = summary.recommendationTrend?.trend?.[0] || {};
        const recomendacion      = fin.recommendationKey  ?? null;  // "buy", "hold", etc.
        const recomendacionScore = fin.recommendationMean != null
          ? +fin.recommendationMean.toFixed(2) : null;              // 1=strongBuy … 5=strongSell
        const precioObjetivo     = fin.targetMeanPrice    ?? null;
        const precioActual       = summary.price?.regularMarketPrice ?? null;
        const upside = precioObjetivo && precioActual
          ? +(((precioObjetivo - precioActual) / precioActual) * 100).toFixed(1) : null;
        const totalAnalistas = (rec.strongBuy ?? 0) + (rec.buy ?? 0) + (rec.hold ?? 0) + (rec.sell ?? 0) + (rec.strongSell ?? 0);
        const desglose = totalAnalistas > 0 ? {
          strongBuy:  rec.strongBuy  ?? 0,
          buy:        rec.buy        ?? 0,
          hold:       rec.hold       ?? 0,
          sell:       rec.sell       ?? 0,
          strongSell: rec.strongSell ?? 0,
        } : null;

        // ── Info básica (price module) ─────────────────────────────────────
        const p = summary.price || {};
        const nombre     = p.shortName  || p.longName  || ticker;
        const sector     = p.sector     ?? null;
        const industria  = p.industry   ?? null;
        const marketCap  = p.marketCap  ?? null;

        results.push({
          ticker,
          nombre,
          sector,
          industria,
          marketCap,
          proximoEarnings:     fechaStr,
          callTime,
          diasRestantes,
          fechaSource:         "yahoo",
          ok:                  !!fechaStr,
          // Estimaciones próximo trimestre
          epsEstimado:         epsConsenso,
          epsEstimadoAlto,
          epsEstimadoBajo,
          revenueEstimado:     revenueConsenso,
          crecimientoRevenue,
          crecimientoEPS,
          numAnalistas,
          // Historial EPS
          historialEPS,
          // Analistas
          recomendacion,
          recomendacionScore,
          precioObjetivo,
          precioActual,
          upside,
          desgloseAnalistas:   desglose,
        });
      } catch(err) {
        console.error(`[Cron earnings] ${ticker}: ${err.message}`);
        results.push({ ticker, proximoEarnings: null, diasRestantes: null, ok: false });
      }
      await new Promise(r => setTimeout(r, 400)); // rate limit
    }

    const outFile  = path.join(__dirname, "output", "earnings.json");
    const existing = fs.existsSync(outFile)
      ? JSON.parse(fs.readFileSync(outFile, "utf8")) : { earnings: [] };
    const updated  = existing.earnings.map(e => results.find(r => r.ticker === e.ticker) || e);
    for (const r of results) if (!updated.find(u => u.ticker === r.ticker)) updated.push(r);
    fs.writeFileSync(outFile, JSON.stringify({
      actualizadoEn: new Date().toISOString(),
      total:         updated.length,
      conFecha:      updated.filter(e => e.proximoEarnings).length,
      earnings:      updated,
    }, null, 2), "utf8");
    console.log(`[Cron earnings] Updated ${results.length} tickers`);
  } catch(e) {
    console.error(`[Cron earnings] Error: ${e.message}`);
  }
});

// Cron 2 — Genera briefings para earnings en los próximos 14 días
// Vercel lo llama a las 05:30 UTC (después de actualizar fechas)
// También: GET /api/cron/briefings?token=supplysignal_cron
app.get("/api/cron/briefings", async (req, res) => {
  if (!cronAuth(req)) return res.status(401).json({ error: "Unauthorized" });

  res.json({ status: "started", message: "Briefing generation running in background", startedAt: new Date().toISOString() });

  // Corre en background sin bloquear la respuesta
  runBriefingAgent({ days: 14 })
    .then(out => console.log(`[Cron briefings] Generated ${out.total} briefings`))
    .catch(e  => console.error(`[Cron briefings] Error: ${e.message}`));
});

// Trigger manual de briefing para un ticker concreto
// GET /api/briefings/refresh/:ticker?token=xxx  o  GET /api/briefings/refresh?token=xxx
app.get("/api/briefings/refresh/:ticker?", async (req, res) => {
  if (!cronAuth(req)) return res.status(401).json({ error: "Unauthorized" });
  const ticker = req.params.ticker?.toUpperCase() || null;
  res.json({ status: "started", ticker: ticker || "all", startedAt: new Date().toISOString() });
  runBriefingAgent({ days: 14, ticker })
    .then(out => console.log(`[Briefing refresh] ${ticker || "all"}: ${out.total} briefings`))
    .catch(e  => console.error(`[Briefing refresh] Error: ${e.message}`));
});

// Warmup: pre-calienta la caché de un ticker en background
// El frontend llama a este endpoint para cada ticker al abrir el tab
app.get("/api/company/warmup/:ticker", async (req, res) => {
  const ticker = req.params.ticker.toUpperCase();
  if (!/^[A-Z0-9.\-]{1,10}$/.test(ticker))
    return res.status(400).json({ error: "Invalid ticker" });

  if (cacheIsFresh(ticker))
    return res.json({ status: "fresh", ticker });

  // Lanza la generación en background sin bloquear
  buildCompanyIntel(ticker).catch(e => console.error(`[warmup ${ticker}] ${e.message}`));
  res.json({ status: "warming", ticker });
});

// Postmortem del agente post-earnings
app.get("/api/postmortem", (req, res) => {
  const ruta = path.join(__dirname, "output", "postmortem.json");
  if (!fs.existsSync(ruta)) return res.json({ postmortems: [], mensaje: "No postmortems yet. Run: python earnings_postmortem_agent.py" });
  try { res.json(JSON.parse(fs.readFileSync(ruta, "utf8"))); }
  catch(e) { res.status(500).json({ error: "Failed to parse postmortem" }); }
});

// ── 404 ───────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ error: "Not found" }));

const PORT = process.env.PORT || 3100;
app.listen(PORT, () => {
  console.log(`\n✅ SupplySignal en http://localhost:${PORT}`);
  console.log(`   Precios: cada 1 minuto · Señales: cada 1 hora\n`);
});
