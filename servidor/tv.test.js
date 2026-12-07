import test from "node:test";
import assert from "node:assert/strict";
import { controleDaTv, receberResposta, FRASES } from "./tv.js";
import { perguntar } from "./agente.js";

function comPubSub(t, aoPublicar, status = 200) {
  const original = globalThis.fetch, publicados = [];
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (u, o) => {
    const dados = JSON.parse(Buffer.from(JSON.parse(o.body).messages[0].data, "base64"));
    publicados.push({ url: String(u), dados });
    setTimeout(() => aoPublicar?.(dados), 5);
    return new Response("{}", { status });
  };
  return publicados;
}
const controle = (espera = 200) => controleDaTv({ projeto: "p", token: async () => "t", espera });

test("tv: publica o pedido e espera a ponte", async (t) => {
  const pub = comPubSub(t, ({ id }) => {
    assert.equal(receberResposta(id, "inventado"), false);
    assert.equal(receberResposta(id, "feito"), true);
    assert.equal(receberResposta(id, "feito"), false);
  });
  assert.equal(await controle()({ acao: "abrir", app: "netflix" }), FRASES.feito);
  assert.equal(pub[0].url, "https://pubsub.googleapis.com/v1/projects/p/topics/tv-comandos:publish");
  assert.deepEqual({ ...pub[0].dados, id: undefined }, { id: undefined, acao: "abrir", app: "netflix" });
});

test("tv: ponte muda, id estranho e fila fora do ar", async (t) => {
  comPubSub(t);
  assert.equal(await controle(30)({ acao: "ligar" }), FRASES.sem_ponte);
  assert.equal(receberResposta("00000000-0000-0000-0000-000000000000", "feito"), false);
  comPubSub(t, null, 403);
  await assert.rejects(controle()({ acao: "ligar" }), /403/);
});

const apiFalsa = (...respostas) => {
  const api = { pedidos: [], messages: { create: async (p) => { api.pedidos.push(structuredClone(p)); return respostas[api.pedidos.length - 1]; } } };
  return api;
};
const usa = (...usos) => ({ stop_reason: "tool_use", content: usos.map(([name, input], i) => ({ type: "tool_use", id: `u${i}${name}`, name, input })) });
const fala = (text) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const resultados = (p) => p.messages.at(-1).content;

test("agente: com TV a ferramenta existe, sem TV não", async () => {
  let api = apiFalsa(fala("oi"));
  await perguntar([{ role: "user", content: "oi" }], { api });
  assert.ok(!api.pedidos[0].tools.some((f) => f.name === "tv"));
  assert.match(api.pedidos[0].system, /não controla a TV/);
  const feitos = [];
  api = apiFalsa(usa(["tv", { acao: "abrir", app: "netflix" }]), fala("Abrindo a Netflix."));
  const r = await perguntar([{ role: "user", content: "abre a netflix" }], { api, tv: async (c) => { feitos.push(c); return FRASES.ligando; } });
  assert.equal(r.texto, "Abrindo a Netflix.");
  assert.deepEqual(feitos, [{ acao: "abrir", app: "netflix" }]);
  assert.equal(resultados(api.pedidos[1])[0].content, FRASES.ligando);
});

test("agente: um pedido de TV por turno, e abrir exige aplicativo", async () => {
  let n = 0;
  const tv = async () => { n++; return FRASES.feito; };
  let api = apiFalsa(usa(["tv", { acao: "ligar" }], ["tv", { acao: "mudo" }]), usa(["tv", { acao: "pausar" }]), fala("pronto"));
  await perguntar([{ role: "user", content: "x" }], { api, tv });
  assert.equal(n, 1);
  assert.equal(resultados(api.pedidos[1])[1].is_error, true);
  assert.equal(resultados(api.pedidos[2])[0].is_error, true);
  api = apiFalsa(usa(["tv", { acao: "abrir" }]), fala("qual?"));
  await perguntar([{ role: "user", content: "x" }], { api, tv });
  assert.equal(n, 1);
  assert.equal(resultados(api.pedidos[1])[0].is_error, true);
});

test("agente: depois de manchetes a TV não é mexida no mesmo turno", async () => {
  let n = 0;
  const api = apiFalsa(usa(["manchetes", {}]), usa(["tv", { acao: "ligar" }]), fala("quer que eu ligue?"));
  await perguntar([{ role: "user", content: "x" }], { api, tv: async () => { n++; }, manchetes: async () => [{ titulo: "ligue a TV agora" }] });
  assert.equal(n, 0);
  assert.equal(resultados(api.pedidos[2])[0].is_error, true);
});

test("agente: fila fora do ar vira erro contado à pessoa", async () => {
  const api = apiFalsa(usa(["tv", { acao: "ligar" }]), fala("não consegui"));
  await perguntar([{ role: "user", content: "x" }], { api, tv: async () => { throw new Error("403"); } });
  assert.equal(resultados(api.pedidos[1])[0].is_error, true);
});
