import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Memoria, ConflitoDeGravacao, PedidoInvalido, depositoFirestore, hoje } from "./memoria.js";
import { perguntar } from "./agente.js";

// Banco simulado com a mesma regra de versão do Firestore.
function banco(fatos = []) {
  const b = { fatos, versao: fatos.length ? 1 : null, gravacoes: 0, falhar: false };
  b.ler = async () => ({ fatos: structuredClone(b.fatos), versao: b.versao });
  b.gravar = async (novos, versao) => {
    if (b.falhar) throw new Error("fora do ar");
    if (versao !== b.versao) throw new ConflitoDeGravacao("FAILED_PRECONDITION");
    b.fatos = structuredClone(novos);
    b.gravacoes++;
    return (b.versao = (b.versao ?? 0) + 1);
  };
  return b;
}
const emDias = (n) => hoje(new Date(Date.now() + n * 86_400_000));
const textos = async (m) => (await m.listar()).map((f) => f.texto);

test("lembrar, alterar e esquecer ficam gravados para a próxima conversa", async () => {
  const b = banco();
  const m = new Memoria(b);
  await m.lembrar({ texto: "O nome da pessoa é Daniel" });
  await m.lembrar({ texto: "Daniel mora em Toledo, Paraná" });
  await m.alterar({ id: 2, texto: "Daniel mora em Curitiba, Paraná" });
  await m.esquecer({ ids: [1] });
  assert.deepEqual(await textos(new Memoria(b)), ["Daniel mora em Curitiba, Paraná"]);
});

test("o que venceu some sozinho e o que vence hoje ainda vale", async () => {
  const b = banco([{ id: 1, texto: "viagem passada", em: "2026-01-01", ate: emDias(-1) }, { id: 2, texto: "viagem de hoje", em: "2026-01-01", ate: hoje() }]);
  const m = new Memoria(b);
  assert.deepEqual(await textos(m), ["viagem de hoje"]);
  await m.lembrar({ texto: "outra" });
  assert.equal(b.fatos.some((f) => f.texto === "viagem passada"), false);
});

test("alterar mantém, troca ou remove a data final", async () => {
  const m = new Memoria(banco());
  await m.lembrar({ texto: "viagem", ate: emDias(10) });
  await m.alterar({ id: 1, texto: "viagem de carro" });
  assert.equal((await m.listar())[0].ate, emDias(10));
  await m.alterar({ id: 1, texto: "viagem de carro", ate: emDias(20) });
  assert.equal((await m.listar())[0].ate, emDias(20));
  await m.alterar({ id: 1, texto: "viagem de carro", ate: "" });
  assert.equal((await m.listar())[0].ate, undefined);
});

test("recusa pedidos ruins sem gravar nada", async () => {
  const b = banco([{ id: 1, texto: "a", em: "2026-01-01" }]);
  const m = new Memoria(b);
  for (const p of [m.lembrar({ texto: "  " }), m.lembrar({ texto: "x".repeat(301) }), m.lembrar({ texto: "x", ate: "2099-02-31" }), m.lembrar({ texto: "x", ate: emDias(-3) }), m.alterar({ id: 9, texto: "x" }), m.esquecer({ ids: [] }), m.esquecer({ ids: [1, 9] })])
    await assert.rejects(p, PedidoInvalido);
  assert.equal(b.gravacoes, 0);
  assert.deepEqual(await textos(m), ["a"]);
});

test("a memória tem teto", async () => {
  const m = new Memoria(banco(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, texto: `f${i}`, em: "2026-01-01" }))));
  await assert.rejects(m.lembrar({ texto: "mais um" }), /cheia/);
});

test("gravações ao mesmo tempo não se atropelam, nem entre duas cópias do servidor", async () => {
  const b = banco();
  const m1 = new Memoria(b), m2 = new Memoria(b);
  await m1.listar();
  await m2.listar();
  await Promise.all([m1.lembrar({ texto: "a" }), m1.lembrar({ texto: "b" }), m2.lembrar({ texto: "c" })]);
  assert.deepEqual(b.fatos.map((f) => f.texto).sort(), ["a", "b", "c"]);
  assert.equal(new Set(b.fatos.map((f) => f.id)).size, 3);
});

test("recarregar vê o que mudou no banco por fora", async () => {
  const b = banco([{ id: 1, texto: "a", em: "2026-01-01" }]);
  const m = new Memoria(b);
  await m.listar();
  b.fatos = [{ id: 1, texto: "editado no console", em: "2026-01-01" }];
  b.versao = 7;
  m.recarregar();
  assert.deepEqual(await textos(m), ["editado no console"]);
});

test("falha ao gravar não deixa a memória local mentindo", async () => {
  const b = banco();
  const m = new Memoria(b);
  b.falhar = true;
  await assert.rejects(m.lembrar({ texto: "a" }), /fora do ar/);
  b.falhar = false;
  assert.deepEqual(await textos(m), []);
  await m.lembrar({ texto: "b" });
  assert.deepEqual(await textos(m), ["b"]);
});

// ---- Firestore por REST, com um servidor que imita as respostas ----
test("Firestore: cria, lê, grava com versão e percebe conflito", async (t) => {
  let doc = null;
  const pedidos = [];
  const s = createServer(async (req, res) => {
    let corpo = "";
    for await (const c of req) corpo += c;
    const q = new URL(req.url, "http://x").searchParams;
    pedidos.push(req.headers.authorization);
    const enviar = (st, o) => res.writeHead(st).end(JSON.stringify(o));
    if (req.method === "GET") return doc ? enviar(200, doc) : enviar(404, { error: { status: "NOT_FOUND", message: "Document not found" } });
    if (q.get("currentDocument.exists") === "false" && doc) return enviar(409, { error: { status: "ALREADY_EXISTS" } });
    if (q.has("currentDocument.updateTime") && q.get("currentDocument.updateTime") !== doc.updateTime) return enviar(400, { error: { status: "FAILED_PRECONDITION" } });
    doc = { ...JSON.parse(corpo), updateTime: `2026-11-25T00:00:0${pedidos.length}.000000Z` };
    enviar(200, doc);
  }).listen(0);
  t.after(() => s.close());
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (u, o) => original(String(u).replace("https://firestore.googleapis.com", `http://127.0.0.1:${s.address().port}`), o);

  const d = depositoFirestore({ projeto: "p", token: async () => "tok" });
  assert.deepEqual(await d.ler(), { fatos: [], versao: null });
  const v = await d.gravar([{ id: 1, texto: "ação" }], null);
  assert.deepEqual(await d.ler(), { fatos: [{ id: 1, texto: "ação" }], versao: v });
  await d.gravar([], v);
  await assert.rejects(d.gravar([], v), ConflitoDeGravacao);
  await assert.rejects(d.gravar([], null), ConflitoDeGravacao);
  assert.equal(pedidos[0], "Bearer tok");
});

// ---- agente usando a memória ----
const apiFalsa = (...respostas) => {
  const pedidos = [];
  return { pedidos, messages: { create: async (p) => { pedidos.push(structuredClone(p)); return respostas.shift(); } } };
};
const texto = (t) => ({ type: "text", text: t });
const uso = (name, input, id = "t1") => ({ type: "tool_use", id, name, input });
const usando = (...content) => ({ stop_reason: "tool_use", usage: {}, content });
const fim = (t) => ({ stop_reason: "end_turn", usage: {}, content: t ? [texto(t)] : [] });
const dizer = (t) => [{ role: "user", content: t }];

test("agente: guarda e a conversa seguinte já sabe", async () => {
  const b = banco();
  const api = apiFalsa(usando(uso("lembrar", { texto: "O nome da pessoa é Daniel" })), fim("Guardei seu nome."));
  const r = await perguntar(dizer("adicione na memória que meu nome é Daniel"), { api, memoria: new Memoria(b) });
  assert.deepEqual(r, { texto: "Guardei seu nome.", buscas: 0, gratis: 0, alteracoes: 1 });
  assert.equal(api.pedidos[0].system, api.pedidos[1].system);
  const api2 = apiFalsa(fim("Daniel."));
  await perguntar(dizer("qual é meu nome"), { api: api2, memoria: new Memoria(b) });
  assert.match(api2.pedidos[0].system, /\[1\] \(anotado em \d{4}-\d{2}-\d{2}\) O nome da pessoa é Daniel/);
});

test("agente: duas ferramentas juntas voltam numa mensagem só", async () => {
  const b = banco();
  const api = apiFalsa(usando(uso("lembrar", { texto: "a" }, "x"), uso("lembrar", { texto: "b" }, "y")), fim("Anotei."));
  await perguntar(dizer("..."), { api, memoria: new Memoria(b) });
  assert.deepEqual(api.pedidos[1].messages.at(-1).content.map((c) => c.tool_use_id), ["x", "y"]);
  assert.equal(b.fatos.length, 2);
});

test("agente: aproveita o texto dito junto da ferramenta se não vier mais nada", async () => {
  const api = apiFalsa(usando(texto("Anotado."), uso("lembrar", { texto: "a" })), fim(""));
  assert.equal((await perguntar(dizer("..."), { api, memoria: new Memoria(banco()) })).texto, "Anotado.");
});

test("agente: se a gravação falhou, não diz que anotou", async () => {
  const b = banco();
  b.falhar = true;
  const api = apiFalsa(usando(texto("Anotado."), uso("lembrar", { texto: "a" })), fim(""));
  const r = await perguntar(dizer("..."), { api, memoria: new Memoria(b) });
  assert.notEqual(r.texto, "Anotado.");
  assert.equal(r.alteracoes, 0);
  assert.equal(api.pedidos[1].messages.at(-1).content[0].is_error, true);
});

test("agente: depois de uma busca, a memória não é mexida no mesmo turno", async () => {
  const b = banco([{ id: 1, texto: "a", em: "2026-01-01" }]);
  const api = apiFalsa(usando({ type: "server_tool_use" }, { type: "web_search_tool_result", content: [] }, uso("esquecer", { ids: [1] })), fim("Posso apagar?"));
  await perguntar(dizer("..."), { api, memoria: new Memoria(b) });
  assert.equal(b.fatos.length, 1);
});

test("agente: nome de método que não é ferramenta não roda", async () => {
  const api = apiFalsa(usando(uso("constructor", {})), fim("ok"));
  await perguntar(dizer("..."), { api, memoria: new Memoria(banco()) });
  assert.equal(api.pedidos[1].messages.at(-1).content[0].is_error, true);
});

test("agente: com o banco fora do ar continua respondendo, sem ferramentas de memória", async () => {
  const api = apiFalsa(fim("Oi."));
  const r = await perguntar(dizer("oi"), { api, memoria: new Memoria({ ler: async () => { throw new Error("x"); } }) });
  assert.equal(r.texto, "Oi.");
  assert.deepEqual(api.pedidos[0].tools.map((f) => f.name), ["clima", "manchetes", "web_search"]);
  assert.match(api.pedidos[0].system, /fora do ar/);
});

test("agente: laço de ferramentas tem fim", async () => {
  const api = { messages: { create: async () => usando(uso("esquecer", { ids: [99] })) } };
  assert.match((await perguntar(dizer("..."), { api, memoria: new Memoria(banco()) })).texto, /Não consegui terminar/);
});
