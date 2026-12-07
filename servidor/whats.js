// WhatsApp pelo celular do dono: o app Android (ponte-whats/) copia o texto das notificações para cá e
// responde pela própria notificação quando o servidor manda, pelo Firebase Cloud Messaging.
// Guarda só texto, por 24 horas, num documento à parte (memoria/whats).
import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { PedidoInvalido, tokenDoServico } from "./memoria.js";
import { limpar } from "./google.js";
import { semAcento } from "./email.js";

const DIA = 86_400_000;
const MAX_MENSAGENS = 80;
const MAX_TEXTO = 1000;
const ESPERA_MS = 5000;
const FALA_DE_CODIGO = /c[óo]digo|\bcode\b|verifica|\botp\b|senha|password|\bpin\b|token|autentica/i;

const texto = (t, max) => (typeof t === "string" ? t.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const chaveDe = (nome) => semAcento(nome).replace(/[^\p{L}\p{N} ]/gu, "").trim();
const quando = (ms) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));

export function chaveConfere(dada, certa) {
  if (typeof dada !== "string" || !certa) return false;
  const h = (t) => createHash("sha256").update(t).digest();
  return timingSafeEqual(h(dada), h(certa));
}

// Acha uma conversa pelo nome dito: igual, depois contendo todas as palavras.
export function acharConversa(nome, conversas) {
  const termo = chaveDe(typeof nome === "string" ? nome : "");
  if (termo.length < 2) throw new PedidoInvalido("diga o nome da conversa");
  const iguais = conversas.filter((c) => chaveDe(c) === termo);
  if (iguais.length === 1) return iguais[0];
  const palavras = termo.split(" ");
  const parecidas = conversas.filter((c) => palavras.every((p) => chaveDe(c).split(" ").some((q) => q.startsWith(p))));
  if (parecidas.length === 1) return parecidas[0];
  if (!parecidas.length) return null;
  throw new PedidoInvalido(`há mais de uma conversa com esse nome: ${parecidas.slice(0, 5).join("; ")}. Pergunte qual.`);
}

export function depositoWhats({ projeto, token = tokenDoServico, documento = "memoria/whats" }) {
  const url = `https://firestore.googleapis.com/v1/projects/${projeto}/databases/(default)/documents/${documento}`;
  const chamar = async (opcoes = {}) => fetch(url, { ...opcoes, headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" }, signal: AbortSignal.timeout(4000) });
  return {
    async ler() {
      const r = await chamar();
      if (r.status === 404) return {};
      if (!r.ok) throw new Error(`Firestore whats: ${r.status}`);
      return JSON.parse((await r.json()).fields?.dados?.stringValue ?? "{}");
    },
    async gravar(dados) {
      const r = await chamar({ method: "PATCH", body: JSON.stringify({ fields: { dados: { stringValue: JSON.stringify(dados) } } }) });
      if (!r.ok) throw new Error(`Firestore whats gravar: ${r.status}`);
    },
  };
}

// Manda um aviso de alta prioridade para o celular acordar e executar.
export function avisoFirebase({ projeto, token = tokenDoServico }) {
  return async (aparelho, dados) => {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${projeto}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
      body: JSON.stringify({ message: { token: aparelho, data: dados, android: { priority: "high", ttl: "30s" } } }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(`Firebase: ${r.status}`);
  };
}

export const FRASES_ENVIO = {
  enviado: "Pronto, enviado no WhatsApp.",
  sem_conversa: "Não deu para enviar: essa conversa não está mais disponível para resposta no celular. Isso acontece quando a notificação some ou o celular reinicia. Só dá depois que essa pessoa mandar mensagem de novo.",
  erro: "O celular recusou o envio. Abra o WhatsApp e confira.",
};

export class Whats {
  #deposito; #avisar; #dados = null; #fila = Promise.resolve(); #esperando = new Map(); #espera; #agora;
  constructor(deposito, { avisar, espera = ESPERA_MS, agora = Date.now } = {}) {
    this.#deposito = deposito; this.#avisar = avisar; this.#espera = espera; this.#agora = agora;
  }

  async #ler() { return (this.#dados ??= await this.#deposito.ler()); }

  #mudar(mudar) {
    const tarefa = this.#fila.then(async () => {
      const d = structuredClone(await this.#ler());
      const corte = this.#agora() - DIA;
      d.mensagens = (d.mensagens ?? []).filter((m) => m.quando > corte);
      d.conversas = Object.fromEntries(Object.entries(d.conversas ?? {}).filter(([, c]) => c.ultima > this.#agora() - 7 * DIA));
      const r = mudar(d);
      await this.#deposito.gravar(d);
      this.#dados = d;
      return r;
    });
    this.#fila = tarefa.catch(() => { this.#dados = null; });
    return tarefa;
  }

  // Vindo do app. "respondiveis" são as conversas que o app consegue responder agora.
  async receber({ mensagens = [], respondiveis = [] } = {}) {
    if (!Array.isArray(mensagens) || !Array.isArray(respondiveis) || mensagens.length > 50) throw new PedidoInvalido("formato inválido");
    return this.#mudar((d) => {
      const silenciadas = new Set((d.silenciadas ?? []).map(chaveDe));
      const vistas = new Set(d.mensagens.map((m) => m.id));
      let novas = 0;
      for (const bruta of mensagens) {
        const conversa = texto(bruta?.conversa, 80);
        const t = texto(bruta?.texto, MAX_TEXTO);
        const ms = Number(bruta?.quando);
        if (!conversa || !t || !Number.isFinite(ms) || ms < this.#agora() - DIA) continue;
        d.conversas[conversa] = { ...d.conversas[conversa], ultima: Math.max(ms, d.conversas[conversa]?.ultima ?? 0), grupo: bruta.grupo === true };
        if (silenciadas.has(chaveDe(conversa))) continue;
        const de = texto(bruta.de, 80) || conversa;
        const id = createHash("sha256").update(`${conversa}|${de}|${ms}|${t}`).digest("hex").slice(0, 16);
        if (vistas.has(id)) continue;
        vistas.add(id);
        d.mensagens.push({ id, conversa, de, texto: limpar(t, { proteger: FALA_DE_CODIGO.test(t) }), quando: ms, grupo: bruta.grupo === true, lida: false });
        novas++;
      }
      const agoraRespondiveis = new Set(respondiveis.filter((x) => typeof x === "string").map((x) => texto(x, 80)));
      for (const [nome, c] of Object.entries(d.conversas)) c.respondivel = agoraRespondiveis.has(nome);
      d.mensagens = d.mensagens.sort((a, b) => a.quando - b.quando).slice(-MAX_MENSAGENS);
      return novas;
    });
  }

  async registrarAparelho(aparelho) {
    if (typeof aparelho !== "string" || aparelho.length < 20 || aparelho.length > 400) throw new PedidoInvalido("token inválido");
    return this.#mudar((d) => { d.aparelho = aparelho; });
  }

  async naoLidas() {
    const d = await this.#ler();
    const corte = this.#agora() - DIA;
    return (d.mensagens ?? []).filter((m) => !m.lida && m.quando > corte).length;
  }

  // Ferramenta do agente: lê e marca como lidas.
  async ler({ conversa, so_novas = true } = {}) {
    return this.#mudar((d) => {
      let lista = d.mensagens.filter((m) => !so_novas || !m.lida);
      if (conversa) {
        const achada = acharConversa(conversa, [...new Set(d.mensagens.map((m) => m.conversa))]);
        if (!achada) throw new PedidoInvalido(`não há mensagens de "${conversa}" nas últimas 24 horas`);
        lista = lista.filter((m) => m.conversa === achada);
      }
      for (const m of lista) d.mensagens.find((x) => x.id === m.id).lida = true;
      return {
        total: lista.length,
        mensagens: lista.slice(-15).map((m) => ({ conversa: m.conversa, ...(m.grupo && { grupo: true, de: m.de }), texto: m.texto, quando: quando(m.quando) })),
        silenciadas: d.silenciadas ?? [],
      };
    });
  }

  async silenciar({ conversa, silenciar }) {
    return this.#mudar((d) => {
      const conhecidas = Object.keys(d.conversas);
      const lista = d.silenciadas ?? [];
      const nome = silenciar ? acharConversa(conversa, conhecidas) ?? texto(conversa, 80) : acharConversa(conversa, lista);
      if (!nome) throw new PedidoInvalido(`"${conversa}" não está na lista de silenciadas`);
      d.silenciadas = silenciar ? [...new Set([...lista, nome])] : lista.filter((x) => x !== nome);
      if (silenciar) d.mensagens = d.mensagens.filter((m) => m.conversa !== nome);
      return silenciar ? `As mensagens de ${nome} não vão mais para a Alexa, só para o celular.` : `As mensagens de ${nome} voltam a vir para a Alexa.`;
    });
  }

  // Ferramenta do agente: prepara a resposta. Só para conversa que o celular consegue responder agora.
  async preparar({ conversa, texto: t }) {
    const d = await this.#ler();
    const nomes = Object.keys(d.conversas ?? {});
    const achada = acharConversa(conversa, nomes);
    if (!achada) throw new PedidoInvalido(`não achei "${conversa}" entre quem mandou mensagem nos últimos dias; só dá para responder a quem mandou mensagem e ainda está nas notificações`);
    if (!d.conversas[achada].respondivel) throw new PedidoInvalido(`a conversa com ${achada} não está mais disponível para resposta no celular; só dá depois que mandarem mensagem de novo`);
    const limpo = texto(t, 700);
    if (!limpo) throw new PedidoInvalido("falta o texto");
    return { tipo: "whats", id: randomUUID(), conversa: achada, grupo: d.conversas[achada].grupo === true, texto: limpo };
  }

  // Só é chamado pelo código depois do "sim". Espera o celular dizer como foi.
  async enviar(p) {
    if (p?.tipo !== "whats" || !/^[0-9a-f-]{36}$/.test(p.id ?? "")) throw new PedidoInvalido("proposta inválida");
    const { aparelho } = await this.#ler();
    if (!aparelho) throw new PedidoInvalido("o app do celular ainda não se registrou");
    const resposta = new Promise((ok) => {
      this.#esperando.set(p.id, ok);
      setTimeout(() => { if (this.#esperando.delete(p.id)) ok(null); }, this.#espera);
    });
    try {
      await this.#avisar(aparelho, { tipo: "responder", id: p.id, conversa: p.conversa, texto: p.texto });
    } catch (e) {
      this.#esperando.delete(p.id);
      throw e;
    }
    return resposta; // null: o celular não respondeu a tempo
  }

  resultado(id, estado) {
    const entregar = this.#esperando.get(id);
    if (!entregar || !Object.hasOwn(FRASES_ENVIO, estado)) return false;
    this.#esperando.delete(id);
    entregar(estado);
    return true;
  }
}

export const fraseDoWhats = (p) => `Vou responder no WhatsApp ${p.grupo ? "no grupo" : "para"} ${p.conversa}: ${p.texto} Confirma?`;
