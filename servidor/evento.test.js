import test from "node:test";
import assert from "node:assert/strict";
import { validarEvento, fraseDoEvento, corpoDoEvento } from "./evento.js";
import { PedidoInvalido, hoje } from "./memoria.js";
import { Google, AcessoVencido } from "./google.js";
import { perguntar } from "./agente.js";
import { tratar } from "./alexa.js";

const emDias = (n) => hoje(new Date(Date.now() + n * 86_400_000));
const dentista = { titulo: "Dentista", data: "2099-11-26", inicio: "15:00" };

test("frase lida tem tudo que vai ser gravado", () => {
  const e = validarEvento({ ...dentista, fim: "15:30", local: "Centro", lembrete_minutos: 120 });
  assert.equal(fraseDoEvento(e), "Vou marcar na agenda: Dentista, quinta-feira, 26 de novembro de 2099, das 15:00 às 15:30, em Centro, com aviso no celular 2 horas antes. Confirma?");
  assert.match(fraseDoEvento(validarEvento({ titulo: "Viagem", data: "2099-11-26" })), /o dia inteiro/);
});

test("sem fim dura uma hora, sem virar o dia", () => {
  assert.equal(validarEvento(dentista).fim, "16:00");
  assert.equal(validarEvento({ ...dentista, inicio: "23:30" }).fim, "23:59");
});

test("corpo gravado: fuso, dia inteiro, sem convidados e sem campo estranho", () => {
  const c = corpoDoEvento(validarEvento({ ...dentista, attendees: [{ email: "x@y" }], lembrete_minutos: 0 }));
  assert.deepEqual(c.start, { dateTime: "2099-11-26T15:00:00", timeZone: "America/Sao_Paulo" });
  assert.deepEqual(c.reminders.overrides, [{ method: "popup", minutes: 0 }]);
  assert.equal(c.attendees, undefined);
  assert.deepEqual(corpoDoEvento(validarEvento({ titulo: "x", data: "2099-12-31" })).end, { date: "2100-01-01" });
});

test("recusa evento ruim", () => {
  const ruins = [{ titulo: " " }, { titulo: "x".repeat(101) }, { data: "2099-13-45" }, { data: "2099-02-30" }, { data: "amanhã" }, { data: emDias(-1) }, { inicio: "25:00" }, { inicio: "3pm" }, { fim: "14:00" }, { fim: "15:00" }, { lembrete_minutos: -1 }, { lembrete_minutos: 1.5 }, { lembrete_minutos: 99999 }, { id: "../x" }];
  for (const r of ruins) assert.throws(() => validarEvento({ ...dentista, ...r }), PedidoInvalido, JSON.stringify(r));
  assert.equal(validarEvento({ ...dentista, data: hoje() }).data, hoje());
});

// ---- Google simulado ----
function comFetch(t, responder) {
  const original = globalThis.fetch, chamadas = [];
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (u, o) => {
    if (String(u).includes("oauth2")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
    chamadas.push({ url: String(u), o });
    return new Response("{}", { status: responder(chamadas.length) });
  };
  return chamadas;
}

test("grava uma vez só, mesmo repetindo depois de uma falha", async (t) => {
  const chamadas = comFetch(t, (n) => (n === 1 ? 503 : 409));
  const g = new Google({ escrita: true });
  const e = validarEvento(dentista);
  await assert.rejects(g.criarEvento(e), /503/);
  await g.criarEvento(e);
  assert.equal(JSON.parse(chamadas[0].o.body).id, JSON.parse(chamadas[1].o.body).id);
  assert.match(chamadas[0].url, /calendars\/primary\/events\?sendUpdates=none$/);
});

test("sem a permissão nova nem tenta; com 403 pede nova autorização", async (t) => {
  const chamadas = comFetch(t, () => 403);
  await assert.rejects(new Google({}).criarEvento(dentista), AcessoVencido);
  assert.equal(chamadas.length, 0);
  await assert.rejects(new Google({ escrita: true }).criarEvento(validarEvento(dentista)), AcessoVencido);
});

// ---- agente ----
const apiFalsa = (...respostas) => {
  const pedidos = [];
  return { pedidos, messages: { create: async (p) => { pedidos.push(structuredClone(p)); return respostas.shift(); } } };
};
const uso = (input, id = "t1", name = "preparar_evento") => ({ type: "tool_use", id, name, input });
const usando = (...content) => ({ stop_reason: "tool_use", usage: {}, content });
const fim = (x) => ({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: x }] });
const dizer = [{ role: "user", content: "marca dentista" }];
let gravou = 0;
const google = { podeCriar: true, criarEvento: async () => { gravou++; } };

test("agente: só propõe, não grava, e a frase vem do código", async () => {
  const api = apiFalsa(usando({ type: "text", text: "Já marquei!" }, uso(dentista)));
  const r = await perguntar(dizer, { api, google });
  assert.match(r.texto, /^Vou marcar na agenda: Dentista/);
  assert.equal(r.proposta.titulo, "Dentista");
  assert.equal(api.pedidos.length, 1);
  assert.equal(gravou, 0);
});

test("agente: proposta inválida volta para o modelo corrigir", async () => {
  const api = apiFalsa(usando(uso({ ...dentista, data: "2099-13-45" })), usando(uso(dentista)));
  const r = await perguntar(dizer, { api, google });
  assert.equal(api.pedidos[1].messages.at(-1).content[0].is_error, true);
  assert.ok(r.proposta);
});

test("agente: dois eventos de uma vez não passam", async () => {
  const api = apiFalsa(usando(uso(dentista, "a"), uso(dentista, "b")), fim("Um de cada vez."));
  const r = await perguntar(dizer, { api, google });
  assert.equal(r.proposta, undefined);
  assert.equal(r.texto, "Um de cada vez.");
});

test("agente: sem PIN não propõe; sem permissão a ferramenta não existe", async () => {
  assert.equal((await perguntar(dizer, { api: apiFalsa(usando(uso(dentista))), google, liberado: false })).precisaPin, true);
  const api = apiFalsa(usando(uso(dentista)), fim("Não consigo."));
  const r = await perguntar(dizer, { api, google: { podeCriar: false } });
  assert.equal(api.pedidos[0].tools.some((f) => f.name === "preparar_evento"), false);
  assert.equal(r.proposta, undefined);
});

// ---- conversa ----
const intencao = (fala, attributes) => ({ session: { attributes }, request: { type: "IntentRequest", intent: { name: "FalaIntent", slots: { fala: { name: "fala", value: fala } } } } });
const dito = (r) => r.response.outputSpeech.text;
function cena({ falha } = {}) {
  const c = { criados: [], perguntas: [], pin: "4071" };
  c.criar = async (p) => { if (falha) throw falha; c.criados.push(p); };
  c.perguntar = async (m) => {
    c.perguntas.push(m.at(-1).content);
    if (!m.at(-1).content.startsWith("marca")) return { texto: "ok", buscas: 0 };
    const proposta = validarEvento(dentista);
    return { texto: fraseDoEvento(proposta), proposta, buscas: 0 };
  };
  return c;
}
const aberta = { liberado: true };

test("conversa: só o sim grava, e grava o que foi lido", async () => {
  const c = cena();
  const r1 = await tratar(intencao("marca dentista", aberta), c);
  assert.equal(c.criados.length, 0);
  const r2 = await tratar(intencao("sim", JSON.parse(JSON.stringify(r1.sessionAttributes))), c);
  assert.equal(dito(r2), "Pronto, está na agenda.");
  assert.deepEqual(c.criados, [r1.sessionAttributes.proposta]);
  assert.equal(r2.sessionAttributes.proposta, undefined);
  assert.deepEqual(r2.sessionAttributes.historico.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.deepEqual(c.perguntas, ["marca dentista"]);
});

test("conversa: não descarta sem fechar", async () => {
  const c = cena();
  const r1 = await tratar(intencao("marca dentista", aberta), c);
  const r2 = await tratar(intencao("não", r1.sessionAttributes), c);
  assert.equal(r2.response.shouldEndSession, false);
  assert.equal(r2.sessionAttributes.proposta, undefined);
  assert.equal(c.criados.length, 0);
});

test("conversa: correção ou outro assunto não grava a proposta antiga", async () => {
  for (const fala of ["não, às quatro da tarde", "sim mas muda para sexta", "que horas são"]) {
    const c = cena();
    const r1 = await tratar(intencao("marca dentista", aberta), c);
    const r2 = await tratar(intencao(fala, r1.sessionAttributes), c);
    assert.equal(c.criados.length, 0, fala);
    assert.equal(r2.sessionAttributes.proposta, undefined);
    assert.equal(c.perguntas.at(-1), fala);
    await tratar(intencao("sim", r2.sessionAttributes), c);
    assert.equal(c.criados.length, 0, fala);
  }
});

test("conversa: proposta sem PIN liberado não grava", async () => {
  const c = cena();
  await tratar(intencao("sim", { proposta: validarEvento(dentista) }), c);
  assert.equal(c.criados.length, 0);
});

test("conversa: falha de rede oferece repetir o mesmo evento", async () => {
  const c = cena({ falha: new Error("timeout") });
  const r1 = await tratar(intencao("marca dentista", aberta), c);
  const r2 = await tratar(intencao("sim", r1.sessionAttributes), c);
  assert.match(dito(r2), /Não tenho certeza/);
  assert.equal(r2.sessionAttributes.proposta.id, r1.sessionAttributes.proposta.id);
});

test("conversa: sem permissão ou inválido avisa e descarta", async () => {
  for (const [falha, re] of [[new AcessoVencido("x"), /autorizar/], [new PedidoInvalido("a data já passou"), /Não gravei: a data/]]) {
    const c = cena({ falha });
    const r1 = await tratar(intencao("marca dentista", aberta), c);
    const r2 = await tratar(intencao("pode marcar", r1.sessionAttributes), c);
    assert.match(dito(r2), re);
    assert.equal(r2.sessionAttributes.proposta, undefined);
  }
});

test("conversa: tchau com proposta pendente não grava", async () => {
  const c = cena();
  const r1 = await tratar(intencao("marca dentista", aberta), c);
  assert.equal((await tratar(intencao("tchau", r1.sessionAttributes), c)).response.shouldEndSession, true);
  assert.equal(c.criados.length, 0);
});
