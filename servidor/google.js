// Gmail (leitura e, se autorizado, envio) e Google Agenda (leitura e, se autorizado, criação de eventos).
import { PedidoInvalido } from "./memoria.js";
import { corpoDoEvento, validarEvento } from "./evento.js";
import { validarEmail, mensagemCrua, mesmoTexto, enderecosDoCabecalho, ehEndereco, ehRobo, semAcento } from "./email.js";

const FUSO = "America/Sao_Paulo";
const MAX_EMAILS = 8;
const MAX_ABERTOS = 3;
const MAX_CORPO = 3000;

export class AcessoVencido extends Error {}

const dataCurta = (d) => new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);

const ENTIDADES = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" };
const semEntidades = (t) => t
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => { const c = parseInt(n, x ? 16 : 10); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ""; })
  .replace(/&(\w+);/g, (tudo, n) => (Object.hasOwn(ENTIDADES, n) ? ENTIDADES[n] : tudo));

export const semHtml = (html) => semEntidades(html
  .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ")
  .replace(/<!--[\s\S]*?-->/g, " ")
  .replace(/<[^>]+>/g, " "));

// Links e códigos de acesso não saem daqui: não servem para a voz e não devem ser ouvidos por quem está perto.
export function limpar(texto, { proteger = false } = {}) {
  let t = texto.replace(/https?:\/\/\S+/gi, "").replace(/[­͏​-‏⁠﻿]/g, "").replace(/\s+/g, " ").trim();
  if (proteger) t = t.replace(/(?<![\p{L}\d])(?=[A-Z\d-]*\d)(?:\d{4,8}|\d{3}[ -]\d{3}|[A-Z\d]{6,8})(?![\p{L}\d])/gu, "[código oculto]");
  return t;
}

const FALA_DE_CODIGO = /c[óo]digo|\bcode\b|verifica|\botp\b|senha|password|\bpin\b|token|autentica|two-factor|2fa/i;

export function corpoDoEmail(payload) {
  const achar = (p, tipo) => {
    if (p?.mimeType === tipo && p.body?.data && !p.filename) return Buffer.from(p.body.data, "base64url").toString("utf8");
    for (const filho of p?.parts ?? []) {
      const t = achar(filho, tipo);
      if (t) return t;
    }
    return "";
  };
  return achar(payload, "text/plain") || semHtml(achar(payload, "text/html"));
}

export class Google {
  #acesso; #token = null; #renovando = null;
  constructor(acesso) { this.#acesso = acesso; }

  #obterToken() {
    if (this.#token && Date.now() < this.#token.vence) return this.#token.valor;
    // Vários pedidos juntos esperam a mesma renovação.
    return (this.#renovando ??= this.#renovar().finally(() => { this.#renovando = null; }));
  }

  async #renovar() {
    const { client_id, client_secret, refresh_token } = this.#acesso;
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ client_id, client_secret, refresh_token, grant_type: "refresh_token" }),
      signal: AbortSignal.timeout(5000),
    });
    const corpo = await r.json().catch(() => ({}));
    if (corpo.error === "invalid_grant") throw new AcessoVencido("a autorização do Google venceu ou foi retirada");
    if (!r.ok) throw new Error(`Google token: ${r.status}`);
    this.#token = { valor: corpo.access_token, vence: Date.now() + (corpo.expires_in - 120) * 1000 };
    return this.#token.valor;
  }

  get podeCriar() { return this.#acesso.escrita === true; }
  get podeEnviar() { return this.#acesso.envio === true; }

  #meu;
  async meuEndereco() {
    this.#meu ??= this.#pedir("https://gmail.googleapis.com/gmail/v1/users/me/profile").then((p) => p.emailAddress.toLowerCase(), (e) => { this.#meu = null; throw e; });
    return this.#meu;
  }

  async #cabecalhos(q, nomes, maximo = 10) {
    const base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
    const lista = await this.#pedir(`${base}?${new URLSearchParams({ q, maxResults: String(maximo) })}`);
    const campos = nomes.map((n) => `metadataHeaders=${n}`).join("&");
    return Promise.all((lista.messages ?? []).map(async (m) => {
      const x = await this.#pedir(`${base}/${encodeURIComponent(m.id)}?format=metadata&${campos}`);
      const cab = (n) => x.payload?.headers?.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value ?? "";
      return { fio: x.threadId, ...Object.fromEntries(nomes.map((n) => [n, cab(n)])) };
    }));
  }

  // Só vale quem já trocou e-mail com o dono (ou está na memória da casa): endereço ditado em voz alta sai errado.
  async destinatario(para, conhecidos = "") {
    const termo = typeof para === "string" ? para.trim().toLowerCase() : "";
    if (termo.length < 2 || termo.length > 100 || /[()"{}]/.test(termo)) throw new PedidoInvalido("diga o nome da pessoa ou o endereço");
    const meu = await this.meuEndereco();
    if (ehEndereco(termo)) {
      if (termo === meu || conhecidos.toLowerCase().includes(termo)) return { endereco: termo, nome: "" };
      const achados = await this.#cabecalhos(`from:${termo} OR to:${termo}`, ["From", "To"], 3);
      const nome = achados.flatMap((a) => enderecosDoCabecalho(`${a.From},${a.To}`)).find((x) => x.endereco === termo)?.nome ?? "";
      if (!achados.length) throw new PedidoInvalido("esse endereço nunca trocou e-mail com o dono; por segurança só envio para quem já trocou ou está na memória");
      return { endereco: termo, nome };
    }
    if (/^(eu|mim|pra mim|para mim|me|meu e-?mail)$/.test(termo)) return { endereco: meu, nome: "" };
    const [recebidos, enviados] = await Promise.all([this.#cabecalhos(`from:(${termo})`, ["From"]), this.#cabecalhos(`in:sent to:(${termo})`, ["To", "Cc"])]);
    const palavras = semAcento(termo).split(/\s+/);
    const unicos = new Map();
    for (const x of [...enviados.flatMap((a) => enderecosDoCabecalho(`${a.To},${a.Cc}`)), ...recebidos.flatMap((a) => enderecosDoCabecalho(a.From))]) {
      const onde = semAcento(`${x.nome} ${x.endereco}`);
      if (x.endereco === meu || ehRobo(x.endereco) || !palavras.every((p) => onde.includes(p))) continue;
      if (!unicos.has(x.endereco) || (!unicos.get(x.endereco).nome && x.nome)) unicos.set(x.endereco, { endereco: x.endereco, nome: x.nome });
    }
    const lista = [...unicos.values()];
    if (lista.length === 1) return lista[0];
    if (!lista.length) throw new PedidoInvalido(`não achei "${para}" entre quem já trocou e-mail com o dono; peça o nome como aparece no e-mail ou o endereço`);
    throw new PedidoInvalido(`há mais de uma pessoa com esse nome: ${lista.slice(0, 4).map((x) => `${x.nome || "sem nome"} (${x.endereco})`).join("; ")}. Pergunte qual e prepare de novo com o endereço.`);
  }

  // A última mensagem que essa pessoa mandou, para a resposta cair na mesma conversa.
  async ultimaDe(endereco) {
    const [m] = await this.#cabecalhos(`from:${endereco}`, ["Subject", "Message-ID"], 1);
    if (!m?.["Message-ID"]) throw new PedidoInvalido("não achei e-mail dessa pessoa para responder; ofereça mandar um e-mail novo");
    return { fio: m.fio, emResposta: m["Message-ID"].trim(), assunto: m.Subject };
  }

  // Numa nova tentativa, vê se a primeira saiu: mesmo destinatário, assunto e texto nos últimos 15 minutos.
  // (O Gmail troca o Message-ID, então não dá para marcar a mensagem.)
  async #jaSaiu(e) {
    const base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
    const desde = Math.floor(Date.now() / 1000) - 15 * 60;
    const { messages = [] } = await this.#pedir(`${base}?${new URLSearchParams({ q: `in:sent to:${e.para} after:${desde}`, maxResults: "5" })}`);
    for (const m of messages) {
      const x = await this.#pedir(`${base}/${encodeURIComponent(m.id)}?format=full`);
      const assunto = x.payload?.headers?.find((h) => h.name.toLowerCase() === "subject")?.value ?? "";
      if (assunto === e.assunto && mesmoTexto(corpoDoEmail(x.payload), e.texto)) return true;
    }
    return false;
  }

  // Só é chamado pelo código depois do "sim" da pessoa; não é ferramenta do modelo.
  async enviarEmail(proposta) {
    if (!this.podeEnviar) throw new AcessoVencido("falta a permissão de enviar e-mails");
    const e = validarEmail(proposta);
    if (e.tentativa && await this.#jaSaiu(e)) return;
    const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { authorization: `Bearer ${await this.#obterToken()}`, "content-type": "application/json" },
      body: JSON.stringify({ raw: mensagemCrua(e), ...(e.fio && { threadId: e.fio }) }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) return;
    if (r.status === 401 || r.status === 403) { this.#token = null; throw new AcessoVencido(`enviar: ${r.status}`); }
    throw new Error(`Gmail enviar: ${r.status}`);
  }

  // Só é chamado pelo código depois do "sim" da pessoa; não é ferramenta do modelo.
  async criarEvento(proposta) {
    if (!this.podeCriar) throw new AcessoVencido("falta a permissão de criar eventos");
    const evento = validarEvento(proposta);
    const r = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none", {
      method: "POST",
      headers: { authorization: `Bearer ${await this.#obterToken()}`, "content-type": "application/json" },
      body: JSON.stringify(corpoDoEvento(evento)),
      signal: AbortSignal.timeout(6000),
    });
    if (r.ok || r.status === 409) return; // 409: este mesmo evento já tinha sido gravado numa tentativa anterior
    if (r.status === 401 || r.status === 403) { this.#token = null; throw new AcessoVencido(`criar evento: ${r.status}`); }
    throw new Error(`Google criar evento: ${r.status}`);
  }

  async #pedir(url) {
    const r = await fetch(url, { headers: { authorization: `Bearer ${await this.#obterToken()}` }, signal: AbortSignal.timeout(6000) });
    if (r.status === 401) { this.#token = null; throw new AcessoVencido("o Google recusou o acesso"); }
    if (!r.ok) throw new Error(`Google ${new URL(url).pathname.split("/").slice(0, 3).join("/")}: ${r.status}`);
    return r.json();
  }

  async emails({ busca, quantidade = 5, abrir = false }) {
    if (typeof busca !== "string" || !busca.trim()) throw new PedidoInvalido("busca vazia");
    const maximo = Math.min(Math.max(Math.trunc(quantidade) || 5, 1), abrir ? MAX_ABERTOS : MAX_EMAILS);
    const base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
    const lista = await this.#pedir(`${base}?${new URLSearchParams({ q: busca, maxResults: String(maximo) })}`);
    const formato = abrir ? "format=full" : "format=metadata&metadataHeaders=From&metadataHeaders=Subject";
    const mensagens = await Promise.all((lista.messages ?? []).map((m) => this.#pedir(`${base}/${encodeURIComponent(m.id)}?${formato}`)));
    return {
      estimativa_total: lista.resultSizeEstimate ?? mensagens.length,
      emails: mensagens.map((m) => {
        const cab = (n) => m.payload?.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? "";
        const assunto = cab("subject");
        const bruto = abrir ? corpoDoEmail(m.payload) : semEntidades(m.snippet ?? "");
        const proteger = FALA_DE_CODIGO.test(`${assunto} ${bruto}`);
        return {
          de: limpar(cab("from")),
          assunto: limpar(assunto, { proteger }),
          quando: dataCurta(new Date(Number(m.internalDate))),
          lido: !m.labelIds?.includes("UNREAD"),
          [abrir ? "texto" : "trecho"]: limpar(bruto, { proteger }).slice(0, MAX_CORPO),
        };
      }),
    };
  }

  async agenda({ de, ate }) {
    for (const d of [de, ate]) if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) throw new PedidoInvalido("datas no formato AAAA-MM-DD");
    if (ate < de) throw new PedidoInvalido("a data final vem antes da inicial");
    if (Date.parse(ate) - Date.parse(de) > 62 * 86_400_000) throw new PedidoInvalido("no máximo dois meses por vez");
    const base = "https://www.googleapis.com/calendar/v3";
    const { items: agendas = [] } = await this.#pedir(`${base}/users/me/calendarList?maxResults=50`);
    const periodo = new URLSearchParams({ timeMin: `${de}T00:00:00-03:00`, timeMax: `${ate}T23:59:59-03:00`, singleEvents: "true", orderBy: "startTime", maxResults: "40" });
    const usadas = agendas.filter((a) => a.selected || a.primary).slice(0, 10);
    const partes = await Promise.all(usadas.map(async (a) => {
      const { items = [] } = await this.#pedir(`${base}/calendars/${encodeURIComponent(a.id)}/events?${periodo}`);
      return items.filter((e) => e.status !== "cancelled").map((e) => ({
        ordem: e.start?.dateTime ? Date.parse(e.start.dateTime) : Date.parse(`${e.start?.date}T00:00:00-03:00`),
        titulo: limpar(e.summary ?? "(sem título)"),
        inicio: e.start?.dateTime ? dataCurta(new Date(e.start.dateTime)) : `${e.start?.date} (dia inteiro)`,
        ...(e.end?.dateTime && { fim: dataCurta(new Date(e.end.dateTime)) }),
        ...(e.location && { local: limpar(e.location).slice(0, 200) }),
        agenda: a.primary ? "principal" : limpar(a.summaryOverride ?? a.summary ?? ""),
      }));
    }));
    const eventos = partes.flat().sort((a, b) => a.ordem - b.ordem).slice(0, 40).map(({ ordem, ...e }) => e);
    return { eventos };
  }
}
