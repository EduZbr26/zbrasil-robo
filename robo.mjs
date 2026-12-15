// Robô do ZBrasil Pro: abre o site num navegador sem tela e deixa as rotinas automáticas do app rodarem.
// Cada execução dura ~40 min (ROBO_MINUTOS); o agendamento roda 5 vezes por dia.
import { chromium } from "playwright";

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

await entrar();
const fim = Date.now() + DURACAO;
let proximaRecarga = Date.now() + RECARREGA;
while (Date.now() < fim) {
  await pagina.waitForTimeout(60e3);
  if (Date.now() >= proximaRecarga) { log("Recarregando o app."); await entrar(); proximaRecarga = Date.now() + RECARREGA; }
}
log(`Fim desta rodada (${erros} erros no último período).`);
await navegador.close();
