// Executa um pedido vindo do agente e avisa como foi. Um pedido por vez, sem repetir.
import { APPS, SemPareamento } from "./tv.js";

const VALIDADE_MS = 15_000;
const ACOES = ["ligar", "desligar", "abrir", "aumentar_volume", "diminuir_volume", "mudo", "pausar", "continuar", "inicio", "voltar", "confirmar"];
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export function validar(c) {
  if (!/^[0-9a-f-]{36}$/.test(c?.id ?? "") || !ACOES.includes(c.acao)) return null;
  if (c.acao === "abrir" && !Object.hasOwn(APPS, c.app ?? "")) return null;
  return { id: c.id, acao: c.acao, app: c.app, vezes: Math.min(Math.max(Math.trunc(Number(c.vezes)) || 1, 1), 15) };
}

export class Executor {
  #tv; #avisar; #espera; #vistos = new Set(); #fila = Promise.resolve();
  constructor(tv, avisar, { espera = 4000 } = {}) { this.#tv = tv; this.#avisar = avisar; this.#espera = espera; }

  receber(bruto, quando, agora = Date.now()) {
    const c = validar(bruto);
    if (!c || !(agora - quando <= VALIDADE_MS)) { console.log("pedido ignorado (inválido ou velho)"); return; }
    if (this.#vistos.has(c.id)) return; // a fila do Google pode entregar duas vezes, e a tecla de ligar também desliga
    this.#vistos.add(c.id);
    if (this.#vistos.size > 200) this.#vistos.delete(this.#vistos.values().next().value);
    return this.#fila = this.#fila.then(() => this.#executar(c));
  }

  async #executar(c) {
    const inicio = Date.now();
    let avisou = false;
    const avisar = async (estado) => {
      console.log(new Date().toLocaleTimeString("pt-BR"), c.acao, c.app ?? "", estado, `${Date.now() - inicio} ms`);
      if (avisou) return;
      avisou = true;
      await this.#avisar(c.id, estado).catch((e) => console.error("aviso:", e.message));
    };
    try {
      const tv = this.#tv;
      const ligada = await tv.estado() === "ligada";
      if (c.acao === "ligar" || c.acao === "abrir") {
        if (ligada && c.acao === "ligar") return await avisar("ja_ligada");
        if (!ligada) {
          await avisar("ligando"); // ligar demora mais que a paciência da Alexa
          if (!await tv.ligar()) return await avisar("nao_ligou");
          if (c.acao === "ligar") return await avisar("ligou");
          await dormir(this.#espera);
        }
        return await avisar(await tv.abrir(c.app) ? "feito" : "sem_aplicativo");
      }
      if (!ligada) return await avisar("desligada");
      if (c.acao === "desligar") await tv.desligar();
      else await tv.tecla(c.acao, c.vezes);
      await avisar("feito");
    } catch (e) {
      console.error(c.acao, e.message);
      await avisar(e instanceof SemPareamento ? "sem_pareamento" : "erro");
    }
  }
}
