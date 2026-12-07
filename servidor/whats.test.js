import test from "node:test";
import assert from "node:assert/strict";
import { Whats, acharConversa, chaveConfere, fraseDoWhats, FRASES_ENVIO } from "./whats.js";
import { perguntar } from "./agente.js";
import { tratar } from "./alexa.js";
import { PedidoInvalido } from "./memoria.js";

const AGORA = Date.parse("2026-11-26T15:00:00Z");
const deposito = (inicial = {}) => {
  const d = { dados: structuredClone(inicial) };
  d.ler = async () => structuredClone(d.dados);
  d.gravar = async (x) => { d.dados = structuredClone(x); };
  return d;
};
const msg = (conversa, texto, minutos = 5, extra = {}) => ({ conversa, de: conversa, texto, quando: AGORA - minutos * 60_000, ...extra });
const novo = (inicial, opcoes = {}) => { const d = deposito(inicial); return { d, w: new Whats(d, { agora: () => AGORA, ...opcoes }) }; };

test("whats: chave do app", () => {
  assert.ok(chaveConfere("abc", "abc"));
  for (const ruim of ["abd", "", undefined, 5]) assert.ok(!chaveConfere(ruim, "abc"));
  assert.ok(!chaveConfere("abc", undefined));
});

test("whats: acha conversa pelo nome dito", () => {
  const nomes = ["Mano Joel", "Joelma Souza", "Família Souza", "Mãe"];
  assert.equal(acharConversa("mae", nomes), "Mãe");
  assert.equal(acharConversa("mano", nomes), "Mano Joel");
  assert.equal(acharConversa("familia", nomes), "Família Souza");
  assert.throws(() => acharConversa("joel", nomes), /mais de uma conversa.*Mano Joel.*Joelma Souza/);
  assert.equal(acharConversa("pedro", nomes), null);
  assert.throws(() => acharConversa("x", nomes), PedidoInvalido);
});

test("whats: recebe, não repete, oculta códigos e esquece depois de 24 horas", async () => {
  const { d, w } = novo({ mensagens: [{ id: "velha", conversa: "X", de: "X", texto: "antiga", quando: AGORA - 25 * 3_600_000, lida: false }] });
  assert.equal(await w.receber({ mensagens: [msg("Mano", "vou passar aí"), msg("Banco", "Seu código de verificação é 482913")], respondiveis: ["Mano"] }), 2);
  assert.equal(await w.receber({ mensagens: [msg("Mano", "vou passar aí")], respondiveis: ["Mano"] }), 0);
  assert.equal(await w.receber({ mensagens: [msg("Mano", "muito velha", 60 * 25), { conversa: "", texto: "x", quando: AGORA }] }), 0);
  assert.deepEqual(d.dados.mensagens.map((m) => m.texto), ["vou passar aí", "Seu código de verificação é [código oculto]"]);
  assert.equal(await w.naoLidas(), 2);
  assert.equal(d.dados.conversas.Mano.respondivel, false); // a última chamada não listou o Mano
  await assert.rejects(w.receber({ mensagens: "x" }), PedidoInvalido);
});

test("whats: ler marca como lidas e filtra por conversa", async () => {
  const { w } = novo();
  await w.receber({ mensagens: [msg("Mano", "oi"), msg("Grupo Futebol", "jogo às 8", 3, { grupo: true, de: "Zé" })] });
  const so = await w.ler({ conversa: "futebol", so_novas: true });
  assert.deepEqual(so.mensagens, [{ conversa: "Grupo Futebol", grupo: true, de: "Zé", texto: "jogo às 8", quando: so.mensagens[0].quando }]);
  assert.equal(await w.naoLidas(), 1);
  assert.equal((await w.ler({ so_novas: true })).total, 1);
  assert.equal((await w.ler({ so_novas: true })).total, 0);
  assert.equal((await w.ler({ so_novas: false })).total, 2);
  await assert.rejects(w.ler({ conversa: "pedro" }), /não há mensagens de "pedro"/);
});

test("whats: silenciar para de trazer e apaga o que tinha; dá para voltar", async () => {
  const { d, w } = novo();
  await w.receber({ mensagens: [msg("Fulana", "oi"), msg("Mano", "e aí")] });
  assert.match(await w.silenciar({ conversa: "fulana", silenciar: true }), /Fulana não vão mais/);
  assert.deepEqual(d.dados.mensagens.map((m) => m.conversa), ["Mano"]);
  assert.equal(await w.receber({ mensagens: [msg("Fulana", "de novo", 1)] }), 0);
  await assert.rejects(w.silenciar({ conversa: "mano", silenciar: false }), /não está na lista/);
  assert.match(await w.silenciar({ conversa: "fulana", silenciar: false }), /voltam a vir/);
  assert.equal(await w.receber({ mensagens: [msg("Fulana", "voltei", 1)] }), 1);
});

test("whats: preparar só para conversa respondível", async () => {
  const { w } = novo();
  await w.receber({ mensagens: [msg("Mano Joel", "oi"), msg("Tia", "oi")], respondiveis: ["Mano Joel"] });
  const p = await w.preparar({ conversa: "mano", texto: " vou hoje à tarde  na sua casa " });
  assert.deepEqual({ ...p, id: undefined }, { tipo: "whats", id: undefined, conversa: "Mano Joel", grupo: false, texto: "vou hoje à tarde na sua casa" });
  assert.equal(fraseDoWhats(p), "Vou responder no WhatsApp para Mano Joel: vou hoje à tarde na sua casa Confirma?");
  await assert.rejects(w.preparar({ conversa: "tia", texto: "oi" }), /não está mais disponível/);
  await assert.rejects(w.preparar({ conversa: "pedro", texto: "oi" }), /não achei "pedro"/);
  await assert.rejects(w.preparar({ conversa: "mano", texto: " " }), /falta o texto/);
});

test("whats: enviar acorda o celular e espera a confirmação", async () => {
  const avisos = [];
  const { w } = novo({ aparelho: "tok".repeat(10) }, { espera: 50, avisar: async (a, dados) => { avisos.push(dados); setTimeout(() => w.resultado(dados.id, "enviado"), 5); } });
  const p = { tipo: "whats", id: "11111111-1111-1111-1111-111111111111", conversa: "Mano", texto: "oi" };
  assert.equal(await w.enviar(p), "enviado");
  assert.deepEqual(avisos, [{ tipo: "responder", id: p.id, conversa: "Mano", texto: "oi" }]);
  assert.equal(w.resultado(p.id, "enviado"), false);
  const mudo = new Whats(deposito({ aparelho: "tok".repeat(10) }), { espera: 20, avisar: async () => {} });
  assert.equal(await mudo.enviar(p), null);
  await assert.rejects(new Whats(deposito(), { avisar: async () => {} }).enviar(p), /ainda não se registrou/);
  await assert.rejects(w.enviar({ ...p, tipo: "email" }), PedidoInvalido);
});

// ---- agente ----
const apiFalsa = (...respostas) => {
  const api = { pedidos: [], messages: { create: async (p) => { api.pedidos.push(structuredClone(p)); return respostas[api.pedidos.length - 1]; } } };
  return api;
};
const usa = (name, input) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "u1", name, input }] });
const fala = (text) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });

test("agente: lê o WhatsApp, conta as novas e depois só responde", async () => {
  const { w } = novo();
  await w.receber({ mensagens: [msg("Mano", "chego às 8")], respondiveis: ["Mano"] });
  const api = apiFalsa(usa("whatsapp", { conversa: "", so_novas: true }), fala("O Mano disse que chega às 8."));
  await perguntar([{ role: "user", content: "tem mensagem?" }], { api, whats: w });
  assert.match(api.pedidos[0].system, /ainda não lidas pela Alexa: 1\./);
  assert.match(api.pedidos[1].messages.at(-1).content[0].content, /chego às 8/);
  assert.deepEqual(api.pedidos[1].tool_choice, { type: "none" });
  assert.equal(await w.naoLidas(), 0);
});

test("agente: prepara a resposta com frase do código; sem PIN pede PIN; sem app não há ferramenta", async () => {
  const { w } = novo();
  await w.receber({ mensagens: [msg("Mano", "vem?")], respondiveis: ["Mano"] });
  const r = await perguntar([{ role: "user", content: "responde pro mano" }], { api: apiFalsa(usa("preparar_whatsapp", { conversa: "mano", texto: "vou sim" })), whats: w });
  assert.equal(r.texto, "Vou responder no WhatsApp para Mano: vou sim Confirma?");
  assert.equal(r.proposta.tipo, "whats");
  assert.equal((await perguntar([{ role: "user", content: "x" }], { api: apiFalsa(usa("whatsapp", { conversa: "", so_novas: true })), whats: w, google: { podeCriar: false }, liberado: false })).precisaPin, true);
  const api = apiFalsa(fala("Não leio WhatsApp."));
  await perguntar([{ role: "user", content: "x" }], { api });
  assert.ok(!api.pedidos[0].tools.some((f) => f.name === "whatsapp"));
});

test("agente: conversa que não dá para responder volta como erro para o modelo explicar", async () => {
  const { w } = novo();
  await w.receber({ mensagens: [msg("Tia", "oi")], respondiveis: [] });
  const api = apiFalsa(usa("preparar_whatsapp", { conversa: "tia", texto: "oi" }), fala("Não dá para responder a Tia agora."));
  const r = await perguntar([{ role: "user", content: "x" }], { api, whats: w });
  assert.equal(r.proposta, undefined);
  assert.match(api.pedidos[1].messages.at(-1).content[0].content, /não está mais disponível/);
});

// ---- conversa ----
const intencao = (fala, attributes) => ({ session: { attributes }, request: { type: "IntentRequest", intent: { name: "FalaIntent", slots: { fala: { name: "fala", value: fala } } } } });
const dito = (r) => r.response.outputSpeech.text;
const proposta = { tipo: "whats", id: "11111111-1111-1111-1111-111111111111", conversa: "Mano", grupo: false, texto: "vou sim" };

test("conversa: 'sim' envia, e cada resultado vira uma frase honesta", async () => {
  for (const [volta, esperado] of [["enviado", FRASES_ENVIO.enviado], ["sem_conversa", FRASES_ENVIO.sem_conversa], [null, /O celular não confirmou a tempo/]]) {
    const r = await tratar(intencao("pode mandar", { historico: [], proposta, liberado: true }), { pin: "4071", enviarWhats: async () => volta });
    if (typeof esperado === "string") assert.equal(dito(r), esperado); else assert.match(dito(r), esperado);
    assert.equal(r.sessionAttributes.proposta, undefined); // nunca repete sozinho
  }
  const n = await tratar(intencao("não", { historico: [], proposta, liberado: true }), { pin: "4071", enviarWhats: async () => { throw new Error("não devia"); } });
  assert.equal(dito(n), "Tudo bem, não enviei. O que mais?");
});

test("conversa: a abertura avisa quantas mensagens novas há", async () => {
  const { w } = novo();
  await w.receber({ mensagens: [msg("Mano", "oi"), msg("Tia", "oi")] });
  const r = await tratar({ request: { type: "LaunchRequest" } }, { whats: w, casa: undefined });
  assert.equal(dito(r), "Oi! Tem 2 mensagens novas no WhatsApp. Pode perguntar.");
});
