// O que a casa sabe fora das anotações: o nome de cada voz reconhecida e se já houve a conversa da manhã hoje.
// Fica num documento à parte (memoria/estado), para não misturar com a lista de fatos.
import { PedidoInvalido, hoje, tokenDoServico } from "./memoria.js";

const FUSO = "America/Sao_Paulo";
export const horaAgora = (data = new Date()) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: FUSO, hour: "2-digit", hourCycle: "h23" }).format(data));

export function estadoFirestore({ projeto, token = tokenDoServico, documento = "memoria/estado" }) {
  const url = `https://firestore.googleapis.com/v1/projects/${projeto}/databases/(default)/documents/${documento}`;
  const chamar = async (opcoes = {}, sufixo = "") => fetch(url + sufixo, { ...opcoes, headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" }, signal: AbortSignal.timeout(4000) });
  return {
    async ler() {
      const r = await chamar();
      if (r.status === 404) return {};
      if (!r.ok) throw new Error(`Firestore estado: ${r.status}`);
      return JSON.parse((await r.json()).fields?.dados?.stringValue ?? "{}");
    },
    async gravar(dados) {
      const r = await chamar({ method: "PATCH", body: JSON.stringify({ fields: { dados: { stringValue: JSON.stringify(dados) } } }) });
      if (!r.ok) throw new Error(`Firestore estado gravar: ${r.status}`);
    },
  };
}

// Nome de gente: letras, espaço, hífen e apóstrofo.
export function validarNome(nome) {
  const n = typeof nome === "string" ? nome.replace(/\s+/g, " ").trim() : "";
  if (!/^[\p{L}][\p{L} '-]{1,39}$/u.test(n)) throw new PedidoInvalido("nome inválido; use só o primeiro nome");
  return n.replace(/(^|[ -])\p{L}/gu, (l) => l.toUpperCase());
}

export class Casa {
  #deposito; #dados = null; #fila = Promise.resolve();
  constructor(deposito) { this.#deposito = deposito; }

  async #ler() { return (this.#dados ??= await this.#deposito.ler()); }

  #mudar(mudar) {
    const tarefa = this.#fila.then(async () => {
      const dados = structuredClone(await this.#ler());
      const r = mudar(dados);
      await this.#deposito.gravar(dados);
      this.#dados = dados;
      return r;
    });
    this.#fila = tarefa.catch(() => { this.#dados = null; });
    return tarefa;
  }

  async nomeDe(pessoa) {
    if (!pessoa) return undefined;
    return (await this.#ler()).vozes?.[pessoa];
  }

  // Liga a voz reconhecida pela Alexa a um nome. Mais de uma voz com o mesmo nome pode, ex.: perfil refeito.
  async apresentar(pessoa, nome) {
    const n = validarNome(nome);
    if (typeof pessoa !== "string" || !pessoa.startsWith("amzn1.ask.person.")) throw new PedidoInvalido("a voz não foi reconhecida");
    return this.#mudar((d) => {
      d.vozes = { ...d.vozes, [pessoa]: n };
      if (Object.keys(d.vozes).length > 10) throw new PedidoInvalido("vozes demais guardadas");
      return `Voz guardada como ${n}.`;
    });
  }

  // A primeira abertura do dia dentro do horário vira a conversa da manhã. Marca antes, para não repetir.
  async primeiraDaManha({ de = 6, ate = 11, agora = new Date() } = {}) {
    const h = horaAgora(agora), dia = hoje(agora);
    if (h < de || h >= ate) return false;
    return this.#mudar((d) => {
      if (d.manha === dia) return false;
      d.manha = dia;
      return true;
    });
  }
}
