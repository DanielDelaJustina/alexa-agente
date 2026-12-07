import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getTestServer } from "@google-cloud/functions-framework/testing";
import { tratar, segundosDeTeste, pendentes } from "./alexa.js";
import { aguardando, controleDaTv, FRASES } from "./tv.js";
import { perguntar, paraFalar, dataPorExtenso } from "./agente.js";
import { PALAVRAS, fraseDaIntencao } from "./palavras.js";

process.env.SKILL_ID = "amzn1.ask.skill.teste";
await import("./index.js");

const intencao = (name, fala, attributes) => ({ session: { attributes }, request: { type: "IntentRequest", intent: { name, slots: { fala: { name: "fala", value: fala } } } } });
const dito = (r) => r.response.outputSpeech.text;
const eco = { perguntar: async (m) => ({ texto: `resposta a: ${m.at(-1).content}`, buscas: 0 }) };
const depois = (ms, texto) => ({ perguntar: () => new Promise((ok) => setTimeout(ok, ms, { texto, buscas: 1 })), prazo: 20 });

// ---- conversa ----
test("abrir reabre o microfone pedindo o campo fala", async () => {
  const r = await tratar({ request: { type: "LaunchRequest" } });
  assert.equal(r.response.shouldEndSession, false);
  assert.equal(r.response.directives[0].slotToElicit, "fala");
});

test("a palavra de apoio volta para a pergunta", async () => {
  assert.equal(dito(await tratar(intencao("FalaQual", "a capital da frança"), eco)), "resposta a: qual a capital da frança");
});

test("o contexto passa de um turno para o outro", async () => {
  const a = await tratar(intencao("FalaIntent", "quem descobriu o brasil"), eco);
  let vistas;
  await tratar(intencao("FalaIntent", "e em que ano", a.sessionAttributes), { perguntar: async (m) => { vistas = m; return { texto: "1500", buscas: 0 }; } });
  assert.deepEqual(vistas.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(vistas[2].content, "e em que ano");
});

test("o histórico tem teto e sempre começa por uma fala da pessoa", async () => {
  let attrs = {}, vistas;
  for (let i = 0; i < 20; i++) attrs = (await tratar(intencao("FalaIntent", `pergunta ${i}`, attrs), { perguntar: async (m) => { vistas = m; return { texto: "ok", buscas: 0 }; } })).sessionAttributes;
  assert.equal(attrs.historico.length, 12);
  assert.equal(vistas[0].role, "user");
});

test("sem valor pede de novo e não perde o contexto", async () => {
  const r = await tratar(intencao("FalaIntent", undefined, { historico: [{ role: "user", content: "x" }] }));
  assert.equal(dito(r), "Pode falar.");
  assert.equal(r.sessionAttributes.historico.length, 1);
});

test("tchau, não e parar encerram", async () => {
  for (const r of [await tratar(intencao("FalaIntent", "tchau")), await tratar(intencao("FalaIntent", "não")), await tratar(intencao("AMAZON.StopIntent"))]) {
    assert.equal(r.response.shouldEndSession, true);
    assert.equal(r.response.directives, undefined);
  }
});

test("fim de sessão não devolve fala", async () => {
  assert.deepEqual((await tratar({ request: { type: "SessionEndedRequest" } })).response, {});
});

test("nome herdado de Object não vira palavra", () => assert.equal(fraseDaIntencao("FalatoString", "x"), "x"));

test("teste de demora não confunde com pergunta", () => {
  assert.equal(segundosDeTeste("teste demora sete"), 7);
  assert.equal(segundosDeTeste("quanto demora a viagem"), null);
  assert.equal(segundosDeTeste("demora quanto para assar"), null);
});

// ---- demora ----
test("resposta lenta: oferece continuar e entrega no turno seguinte", async () => {
  let mantido;
  const a = await tratar(intencao("FalaIntent", "placar do jogo"), { ...depois(60, "dois a um"), manter: (id) => { mantido = id; } });
  assert.match(dito(a), /Ainda estou pesquisando/);
  assert.equal(a.sessionAttributes.pendente, mantido);
  const b = await tratar(intencao("FalaIntent", "sim", a.sessionAttributes), { prazo: 500 });
  assert.equal(dito(b), "dois a um");
  assert.equal(b.sessionAttributes.pendente, undefined);
  assert.equal(b.sessionAttributes.historico.length, 2);
  assert.equal(pendentes.has(mantido), false);
});

test("resposta lenta: não cancela sem fechar a conversa", async () => {
  const a = await tratar(intencao("FalaIntent", "placar"), depois(60, "x"));
  const b = await tratar(intencao("FalaIntent", "não", a.sessionAttributes));
  assert.equal(b.response.shouldEndSession, false);
  assert.equal(b.sessionAttributes.pendente, undefined);
});

test("resposta lenta: outra pergunta substitui", async () => {
  const a = await tratar(intencao("FalaIntent", "placar"), depois(60, "x"));
  const b = await tratar(intencao("FalaIntent", "que dia é hoje", a.sessionAttributes), eco);
  assert.equal(dito(b), "resposta a: que dia é hoje");
});

test("instância reiniciada: avisa que perdeu", async () => {
  const r = await tratar(intencao("FalaIntent", "sim", { historico: [], pendente: "00000000-0000-0000-0000-000000000000" }));
  assert.match(dito(r), /Perdi essa pesquisa/);
});

test("falha do agente vira aviso falado", async () => {
  const r = await tratar(intencao("FalaIntent", "oi tudo bem"), { perguntar: async () => { throw new Error("529"); } });
  assert.match(dito(r), /Não consegui falar/);
});

// ---- agente, com API simulada ----
const apiFalsa = (...respostas) => {
  const pedidos = [];
  return { pedidos, messages: { create: async (p) => { pedidos.push(structuredClone(p)); return respostas.shift(); } } };
};
const texto = (t) => ({ type: "text", text: t });

test("agente: ignora o aviso antes da busca e conta as buscas", async () => {
  const api = apiFalsa({ stop_reason: "end_turn", usage: { server_tool_use: { web_search_requests: 1 } }, content: [{ type: "thinking", thinking: "" }, texto("Vou pesquisar."), { type: "server_tool_use" }, { type: "web_search_tool_result", content: [] }, texto("O dólar está "), texto("a cinco reais.")] });
  assert.deepEqual(await perguntar([{ role: "user", content: "dólar" }], { api }), { texto: "O dólar está a cinco reais.", buscas: 1, gratis: 0, alteracoes: 0 });
  assert.equal(api.pedidos[0].tools.at(-1).type, "web_search_20250305");
});

test("agente: continua depois de pause_turn", async () => {
  const pausa = [{ type: "server_tool_use" }];
  const api = apiFalsa({ stop_reason: "pause_turn", usage: {}, content: pausa }, { stop_reason: "end_turn", usage: {}, content: [texto("Pronto.")] });
  assert.equal((await perguntar([{ role: "user", content: "x" }], { api })).texto, "Pronto.");
  assert.deepEqual(api.pedidos[1].messages.at(-1), { role: "assistant", content: pausa });
});

test("agente: recusa e resposta vazia têm fala própria", async () => {
  assert.match((await perguntar([], { api: apiFalsa({ stop_reason: "refusal", content: [] }) })).texto, /não consigo/);
  assert.match((await perguntar([], { api: apiFalsa({ stop_reason: "end_turn", content: [] }) })).texto, /Não consegui terminar/);
});

test("texto limpo para a voz", () => {
  assert.equal(paraFalar("**Oi** [site](https://a.com) veja https://b.com 😀 [1]\n- item"), "Oi site veja item");
  assert.ok(paraFalar("Uma frase bem comum. ".repeat(200)).length <= 1500);
  assert.match(dataPorExtenso(new Date("2026-11-25T01:00:00Z")), /24 de novembro de 2026/);
});

// ---- modelo e HTTP ----
test("modelo: toda palavra tem intenção e o campo livre nunca está sozinho", () => {
  const arquivo = new URL("../skill/modelo-pt-BR.json", import.meta.url);
  const { languageModel: lm, dialog } = JSON.parse(readFileSync(arquivo)).interactionModel;
  const nomes = lm.intents.map((i) => i.name);
  assert.equal(new Set(nomes).size, nomes.length);
  for (const c of Object.keys(PALAVRAS)) assert.ok(nomes.includes(`Fala${c}`));
  for (const i of lm.intents) for (const s of i.samples) assert.match(s, /^\S.* \{fala\}$/);
  assert.ok(nomes.includes(dialog.intents[0].name));
});

test("HTTP recusa o que não vem da Amazon e só mantém pergunta existente", async (t) => {
  const servidor = getTestServer("alexa").listen(0);
  t.after(() => servidor.close());
  const url = `http://127.0.0.1:${servidor.address().port}`;
  const corpo = JSON.stringify({
    context: { System: { application: { applicationId: process.env.SKILL_ID } } },
    request: { type: "LaunchRequest", timestamp: new Date().toISOString() },
  });
  const post = (headers = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: corpo });
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await post()).status, 400);
  assert.equal((await post({ SignatureCertChainUrl: "https://exemplo.com/echo.api/c.pem", "Signature-256": "AAAA" })).status, 400);
  assert.equal((await fetch(`${url}/manter/00000000-0000-0000-0000-000000000000`)).status, 404);
  const tv = (id, estado) => fetch(`${url}/tv/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ estado }) });
  assert.equal((await tv("00000000-0000-0000-0000-000000000000", "feito")).status, 404);
  const original = globalThis.fetch;
  globalThis.fetch = async (u, o) => String(u).includes("pubsub") ? new Response("{}") : original(u, o);
  t.after(() => { globalThis.fetch = original; });
  const pedido = controleDaTv({ projeto: "p", token: async () => "t", espera: 2000 })({ acao: "ligar" });
  const [id] = aguardando();
  assert.equal((await tv(id, "qualquer")).status, 404);
  assert.equal((await tv(id, "ligando")).status, 204);
  assert.equal(await pedido, FRASES.ligando);
  const a = await tratar(intencao("FalaIntent", "algo lento"), depois(60, "x"));
  assert.equal((await fetch(`${url}/manter/${a.sessionAttributes.pendente}`)).status, 204);
});
