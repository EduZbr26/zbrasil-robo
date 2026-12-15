// Robô do ZBrasil Pro: abre o site num navegador sem tela e deixa as rotinas automáticas do app rodarem.
// Cada execução dura ~40 min (ROBO_MINUTOS); o agendamento roda 5 vezes por dia.
import { chromium } from "playwright";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

const SITE = process.env.ROBO_URL || "https://zbrasilpro.vercel.app";
const CHAVE = process.env.ROBO_CHAVE;
const DURACAO = Number(process.env.ROBO_MINUTOS || 350) * 60e3;
const RECARREGA = 2 * 60 * 60e3; // recarrega a cada 2 h para pegar versão nova do app e liberar memória
if (!CHAVE) { console.error("Falta o segredo ROBO_CHAVE."); process.exit(1); }

const log = (...a) => console.log(new Date().toISOString(), ...a);
const navegador = await chromium.launch();
const ctx = await navegador.newContext({ viewport: { width: 1400, height: 900 }, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
const pagina = await ctx.newPage();
// O registro desta execução é público (repositório público): só contamos erros, nunca o texto deles,
// para nada da operação (produtos, pedidos, valores, respostas do ML) aparecer ali. As falhas completas ficam no app.
let erros = 0;
pagina.on("console", m => { if (m.type() === "error") erros++; });
pagina.on("pageerror", () => erros++);

async function entrar() {
  const r = await pagina.request.post(SITE + "/api/robo/entrar", { headers: { "x-robo-chave": CHAVE } });
  if (!r.ok()) throw new Error(`Login do robô recusado (código ${r.status()}).`);
  await pagina.goto(SITE + "/?robo=1", { waitUntil: "load", timeout: 120e3 });
  if (new URL(pagina.url()).pathname.startsWith("/login")) throw new Error("O site mandou o robô para a tela de login.");
  log("App aberto.");
}

/* Cópia dos dados entre rodadas: sem ela, cada rodada baixaria tudo do banco de novo (~17 MB), o que gasta a cota do Neon.
   O arquivo fica no cache do GitHub Actions, que é visível a quem mexe no repositório público: por isso vai criptografado
   (AES-256-GCM) com uma chave derivada do segredo ROBO_CHAVE. Sem o segredo ninguém lê; se algo falhar, a rodada só baixa tudo. */
const ARQ = "copia.enc", K = scryptSync(CHAVE, "zbrasil-robo-copia", 32);
async function restauraCopia() {
  if (!existsSync(ARQ)) { log("Sem cópia anterior: vai baixar tudo."); return; }
  try {
    const b = readFileSync(ARQ), d = createDecipheriv("aes-256-gcm", K, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28));
    const itens = JSON.parse(gunzipSync(Buffer.concat([d.update(b.subarray(28)), d.final()])).toString());
    await pagina.goto(SITE + "/login", { waitUntil: "load", timeout: 120e3 });
    const n = await pagina.evaluate(async itens => new Promise((ok, falha) => {
      const r = indexedDB.open("zbrasil-pro", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("cols");
      r.onerror = () => falha(new Error("idb"));
      r.onsuccess = () => { const t = r.result.transaction("cols", "readwrite"), s = t.objectStore("cols"); itens.forEach(([k, v]) => s.put(v, k)); t.oncomplete = () => { r.result.close(); ok(itens.length); }; t.onerror = () => falha(new Error("idb")); };
    }), itens);
    log(`Cópia anterior restaurada (${n} coleções).`);
  } catch (e) { log("Cópia anterior não abriu: vai baixar tudo."); }
}
async function guardaCopia() {
  try {
    await pagina.waitForTimeout(5000); // o app grava a cópia local 3 s depois da última mudança
    const itens = await pagina.evaluate(() => new Promise((ok, falha) => {
      const r = indexedDB.open("zbrasil-pro", 1);
      r.onerror = () => falha(new Error("idb"));
      r.onsuccess = () => { const out = [], c = r.result.transaction("cols").objectStore("cols").openCursor();
        c.onsuccess = () => { const x = c.result; if (x) { out.push([x.key, x.value]); x.continue(); } else ok(out); }; c.onerror = () => falha(new Error("idb")); };
    }));
    if (!itens.length) return;
    const iv = randomBytes(12), ci = createCipheriv("aes-256-gcm", K, iv), corpo = Buffer.concat([ci.update(gzipSync(Buffer.from(JSON.stringify(itens)))), ci.final()]);
    writeFileSync(ARQ, Buffer.concat([iv, ci.getAuthTag(), corpo]));
    log(`Cópia guardada para a próxima rodada (${itens.length} coleções).`);
  } catch (e) { log("Não guardou a cópia desta rodada."); }
}

await restauraCopia();
await entrar();
const fim = Date.now() + DURACAO;
let proximaRecarga = Date.now() + RECARREGA;
while (Date.now() < fim) {
  await pagina.waitForTimeout(60e3);
  if (Date.now() >= proximaRecarga) { log("Recarregando o app."); await entrar(); proximaRecarga = Date.now() + RECARREGA; }
}
await guardaCopia();
log(`Fim desta rodada (${erros} erros no último período).`);
await navegador.close();
