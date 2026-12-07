// Ponte entre o agente e a TV. Roda num aparelho da casa que fique ligado.
//   node ponte.js parear         acha a TV (ligada) e pede autorização na tela dela
//   node ponte.js apps           mostra quais aplicativos a TV tem
//   node ponte.js abrir netflix  testa sem passar pela Alexa (também: ligar, desligar, mudo...)
//   node ponte.js                fica de plantão
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { APPS, Tv, procurar } from "./tv.js";
import { Executor } from "./comandos.js";
import { Fila } from "./nuvem.js";

const pasta = path.join(os.homedir(), ".ponte-tv"); // fora do projeto: guarda o acesso à TV e à fila
const arquivo = path.join(pasta, "tv.json");
const ler = async (a) => { try { return JSON.parse((await fs.readFile(a, "utf8")).replace(/^﻿/, "")); } catch { return null; } };
const salvar = async (c) => { await fs.mkdir(pasta, { recursive: true, mode: 0o700 }); await fs.writeFile(arquivo, JSON.stringify(c), { mode: 0o600 }); };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const [acao, extra] = process.argv.slice(2);

async function parear() {
  const tvs = await procurar();
  if (!tvs.length) throw new Error("Nenhuma TV Samsung achada. Ela precisa estar ligada e na mesma rede deste aparelho.");
  const tv = extra ? tvs.find((t) => t.ip === extra) : tvs.length === 1 ? tvs[0] : null;
  if (!tv) {
    console.log("Rode de novo com o IP da TV:");
    for (const t of tvs) console.log(`  node ponte.js parear ${t.ip}   (${t.name})`);
    return;
  }
  if (!tv.wifiMac) throw new Error("A TV não informou o endereço de rede dela.");
  console.log(`Achei: ${tv.name} (${tv.modelName}). Olhe para a TV e escolha Permitir.`);
  if (!await new Tv({ ip: tv.ip, mac: tv.wifiMac, id: tv.id }, { salvar }).parear()) throw new Error("A TV conectou, mas não deu autorização permanente.");
  console.log(`Pronto, pareada. Estado que ela informa: ${tv.PowerState ?? "nenhum"}.`);
}

async function plantao(tv) {
  const chave = await ler(path.join(pasta, "chave-fila.json"));
  const { url } = await ler(path.join(pasta, "servidor.json")) ?? {};
  if (!chave || !url?.startsWith("https://")) throw new Error("Falta o acesso à fila: rode infra/criar-ponte-tv.ps1.");
  const avisar = async (id, estado) => {
    const r = await fetch(`${url}/tv/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ estado }), signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`servidor: ${r.status}`);
  };
  const executor = new Executor(tv, avisar), fila = new Fila(chave, "tv-ponte");
  console.log("De plantão. Ctrl+C para parar.");
  for (let falhas = 0; ;) {
    const inicio = Date.now();
    try {
      for (const { dados, quando } of await fila.proximos()) executor.receber(dados, quando);
      falhas = 0;
      if (Date.now() - inicio < 1000) await dormir(500);
    } catch (e) {
      console.error(new Date().toLocaleTimeString("pt-BR"), e.message);
      await dormir(Math.min(2000 * 2 ** falhas++, 60_000));
    }
  }
}

async function principal() {
  if (acao === "parear") return parear();
  const config = await ler(arquivo);
  if (!config) throw new Error("Pareie primeiro: node ponte.js parear");
  const tv = new Tv(config, { salvar });
  if (!acao) return plantao(tv);
  if (acao === "estado") return console.log(await tv.estado());
  if (acao === "apps") {
    for (const a of Object.keys(APPS)) { const r = await tv.achar(a); console.log(a, r ? `${r.nome} (${r.id})` : "não achei"); }
    return;
  }
  await new Executor(tv, async () => {}).receber({ id: randomUUID(), acao, app: extra, vezes: extra }, Date.now());
}

principal().catch((e) => { console.error(e.message); process.exitCode = 1; });
