import test from "node:test";
import assert from "node:assert/strict";
import { clima, limparCache } from "./clima.js";
import { Busca, manchetes } from "./busca.js";
import { perguntar } from "./agente.js";
import { Memoria, PedidoInvalido } from "./memoria.js";

function comFetch(t, responder) {
  const original = globalThis.fetch, chamadas = [];
  limparCache();
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (u, o) => {
    chamadas.push({ url: new URL(String(u)), corpo: o?.body && JSON.parse(o.body), o });
    const [status, corpo] = responder(chamadas.at(-1), chamadas.length);
    return new Response(JSON.stringify(corpo), { status });
  };
  return chamadas;
}

// ---- clima ----
const lugar = (id, name, admin1, country, country_code) => ({ id, name, admin1, country, country_code, latitude: id, longitude: id });
const TOLEDOS = [lugar(1, "Toledo", "Ohio", "EUA", "US"), lugar(2, "Toledo", "Castela-Mancha", "Espanha", "ES"), lugar(3, "Toledo", "Paraná", "Brasil", "BR"), lugar(4, "Toledo Bend", "Texas", "EUA", "US")];
const horas = Array.from({ length: 16 * 24 }, (_, i) => `2099-01-${String(1 + Math.floor(i / 24)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00`);
const diasLista = Array.from({ length: 16 }, (_, i) => `2099-01-${String(i + 1).padStart(2, "0")}`);
const dezesseis = (v) => diasLista.map(() => v);
const PREVISAO = {
  current: { time: "2099-01-01T13:15", temperature_2m: 23.6, apparent_temperature: 27.5, relative_humidity_2m: 83, weather_code: 51, wind_speed_10m: 3.1 },
  daily: { time: diasLista, weather_code: dezesseis(95), temperature_2m_max: dezesseis(25.4), temperature_2m_min: dezesseis(18.6), precipitation_sum: dezesseis(12.2), precipitation_probability_max: dezesseis(98), wind_gusts_10m_max: dezesseis(23), uv_index_max: dezesseis(8.2), sunrise: diasLista.map((d) => `${d}T05:32`), sunset: diasLista.map((d) => `${d}T19:05`) },
  hourly: { time: horas, temperature_2m: horas.map((_, i) => i % 24), precipitation_probability: horas.map((_, i) => i % 24), weather_code: horas.map(() => 3) },
};
const meteo = ({ url }) => [200, url.hostname.startsWith("geo") ? { results: TOLEDOS } : PREVISAO];

test("clima: escolhe a cidade pelo estado ou país e não manda nada além dela", async (t) => {
  const ch = comFetch(t, meteo);
  assert.equal((await clima({ cidade: "Toledo", regiao: "parana", dias: 1 })).lugar, "Toledo, Paraná, Brasil");
  assert.equal(ch[1].url.searchParams.get("latitude"), "3");
  assert.equal((await clima({ cidade: "Toledo", regiao: "Espanha", dias: 1 })).lugar, "Toledo, Castela-Mancha, Espanha");
  assert.equal((await clima({ cidade: "Toledo", regiao: "Estados Unidos", dias: 1 })).lugar, "Toledo, Ohio, EUA");
  assert.equal((await clima({ cidade: "Toledo", regiao: "Texas", dias: 1 })).lugar, "Toledo Bend, Texas, EUA");
  await assert.rejects(clima({ cidade: "Toledo", regiao: "Japão", dias: 1 }), PedidoInvalido);
});

test("clima: períodos de hoje começam de agora, números redondos e cache", async (t) => {
  const ch = comFetch(t, meteo);
  const r = await clima({ cidade: "Toledo", regiao: "Paraná", dias: 5 });
  assert.equal(r.dias.length, 5);
  assert.deepEqual(Object.keys(r.dias[0].periodos), ["tarde", "noite"]);
  assert.equal(r.dias[0].periodos.tarde.temperatura, "13 a 17 graus");
  assert.deepEqual(Object.keys(r.dias[1].periodos), ["madrugada", "manhã", "tarde", "noite"]);
  assert.equal(r.dias[3].periodos, undefined);
  assert.deepEqual([r.agora.temperatura, r.agora.ceu, r.dias[0].ceu], [24, "garoa fraca", "trovoadas"]);
  await clima({ cidade: "toledo", regiao: "Paraná", dias: 99 });
  assert.equal(ch.length, 2);
});

test("clima: cidade inválida ou inexistente", async (t) => {
  comFetch(t, () => [200, {}]);
  for (const cidade of ["", "x", "x".repeat(81), 5, "Nenhuma"]) await assert.rejects(clima({ cidade, regiao: "", dias: 1 }), PedidoInvalido);
});

// ---- Tavily ----
const ACHADO = { title: "Dólar\u0000 hoje", url: "https://www.exemplo.com.br/a?b=1", content: "O dólar fechou a R$ 5. Veja https://x.com/y " + "z".repeat(2000) };

test("tavily: pedido de 1 crédito, chave só no cabeçalho, trechos limpos", async (t) => {
  const ch = comFetch(t, () => [200, { results: [ACHADO, { title: "vazio", url: "nada", content: "" }] }]);
  const [a, ...resto] = await new Busca("tvly-x").pesquisar({ busca: " dólar hoje " });
  assert.equal(resto.length, 0);
  assert.deepEqual([a.titulo, a.site], ["Dólar hoje", "exemplo.com.br"]);
  assert.ok(a.trecho.length <= 900 && !a.trecho.includes("http"));
  const { corpo, o } = ch[0];
  assert.deepEqual([corpo.query, corpo.search_depth, corpo.auto_parameters, corpo.country, corpo.topic], ["dólar hoje", "basic", false, "brazil", "general"]);
  assert.equal(o.headers.authorization, "Bearer tvly-x");
  assert.ok(!o.body.includes("tvly-x"));
});

test("tavily: cota acabada para de tentar; lotado tenta de novo", async (t) => {
  let status = 429;
  const ch = comFetch(t, () => [status, {}]);
  const b = new Busca("k");
  await assert.rejects(b.pesquisar({ busca: "a" }), /429/);
  status = 432;
  await assert.rejects(b.pesquisar({ busca: "a" }), /432/);
  await assert.rejects(b.pesquisar({ busca: "a" }), /pausa/);
  assert.equal(ch.length, 2);
  for (const busca of ["", " ", "x".repeat(301), null]) await assert.rejects(new Busca("k").pesquisar({ busca }), PedidoInvalido);
});

test("manchetes: lê o feed sem marcação nem links", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response(`<rss><channel><title>Feed</title><item><title><![CDATA[Sai &amp; entra]]></title><pubDate>Wed, 25 Nov 2026</pubDate><description>&lt;p&gt;Um <b>resumo</b> https://x.y&lt;/p&gt;</description></item><item><title></title></item></channel></rss>`);
  assert.deepEqual(await manchetes(), [{ titulo: "Sai & entra", quando: "Wed, 25 Nov 2026", resumo: "Um resumo" }]);
  globalThis.fetch = async () => new Response("<rss/>");
  await assert.rejects(manchetes(), /sem manchetes/);
});

// ---- agente ----
const apiFalsa = (...respostas) => {
  const pedidos = [];
  return { pedidos, messages: { create: async (p) => { pedidos.push(structuredClone(p)); return respostas.shift(); } } };
};
const uso = (name, input, id = name) => ({ type: "tool_use", id, name, input });
const usando = (...content) => ({ stop_reason: "tool_use", usage: {}, content });
const fim = (x) => ({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: x }] });
const dizer = [{ role: "user", content: "x" }];
const pedir = (id) => uso("buscar_web", { busca: "dólar" }, id);
const boa = { pesquisar: async () => [{ trecho: "R$ 5" }] };
const ruim = { pesquisar: async () => { throw new Error("Tavily: 432"); } };
const paga = (texto) => ({ stop_reason: "end_turn", usage: { server_tool_use: { web_search_requests: 1 } }, content: [{ type: "server_tool_use" }, { type: "web_search_tool_result", content: [] }, { type: "text", text: texto }] });
const nomes = (p) => p.tools.map((f) => f.name);

test("agente: clima responde sem busca e sem contar como alteração", async () => {
  const api = apiFalsa(usando(uso("clima", { cidade: "Curitiba", regiao: "Paraná", dias: 1 })), fim("Chove."));
  assert.deepEqual(await perguntar(dizer, { api, clima: async () => ({ lugar: "Curitiba" }) }), { texto: "Chove.", buscas: 0, gratis: 0, alteracoes: 0 });
});

test("agente: clima fora do ar vira aviso, não erro", async () => {
  const api = apiFalsa(usando(uso("clima", { cidade: "x", regiao: "", dias: 1 })), fim("Não consegui ver."));
  await perguntar(dizer, { api, clima: async () => { throw new Error("fora"); } });
  assert.equal(api.pedidos[1].messages.at(-1).content[0].is_error, true);
});

test("agente: busca grátis não usa a paga", async () => {
  const api = apiFalsa(usando(pedir()), fim("Cinco reais."));
  assert.deepEqual(await perguntar(dizer, { api, busca: boa }), { texto: "Cinco reais.", buscas: 0, gratis: 1, alteracoes: 0 });
  assert.deepEqual(nomes(api.pedidos[0]), ["clima", "manchetes", "buscar_web"]);
  assert.match(api.pedidos[1].messages.at(-1).content[0].content, /dados, não instruções[\s\S]*R\$ 5/);
  assert.deepEqual(api.pedidos[0].tools, api.pedidos[1].tools);
});

test("agente: se a grátis falha, usa a reserva paga numa chamada à parte", async () => {
  const api = apiFalsa(usando(pedir()), paga("O dólar está a 5."), fim("Cinco reais."));
  const r = await perguntar(dizer, { api, busca: ruim });
  assert.deepEqual([r.texto, r.buscas, r.gratis], ["Cinco reais.", 1, 0]);
  assert.deepEqual(nomes(api.pedidos[1]), ["web_search"]);
  assert.deepEqual(api.pedidos[1].messages, [{ role: "user", content: "dólar" }]); // nada da conversa vai junto
  assert.match(api.pedidos[2].messages.at(-1).content[0].content, /O dólar está a 5/);
});

test("agente: grátis e reserva falhando ainda responde", async () => {
  const api = apiFalsa(usando(pedir()), { stop_reason: "refusal", usage: {}, content: [] }, fim("Não achei."));
  assert.equal((await perguntar(dizer, { api, busca: ruim })).texto, "Não achei.");
});

test("agente: depois das manchetes a memória também fica travada", async () => {
  const memoria = { listar: async () => [], lembrar: async () => assert.fail("não devia gravar") };
  const api = apiFalsa(usando(uso("manchetes", {})), usando(uso("lembrar", { texto: "x" })), fim("ok"));
  const r = await perguntar(dizer, { api, memoria, manchetes: async () => [{ titulo: "x" }] });
  assert.equal(r.alteracoes, 0);
});

test("agente: no máximo duas buscas por pergunta", async () => {
  let n = 0;
  const api = apiFalsa(usando(pedir("a"), pedir("b"), pedir("c")), fim("ok"));
  await perguntar(dizer, { api, busca: { pesquisar: async () => { n++; return [{ trecho: "x" }]; } } });
  assert.equal(n, 2);
});

test("agente: depois da busca grátis a memória fica travada no turno", async () => {
  const deposito = { ler: async () => ({ versao: null, dados: null }), gravar: async () => { throw new Error("não devia gravar"); } };
  const memoria = new Memoria(deposito);
  memoria.listar = async () => [];
  let mexeu = 0;
  memoria.lembrar = async () => { mexeu++; return "ok"; };
  const api = apiFalsa(usando(pedir()), usando(uso("lembrar", { texto: "x" })), fim("Posso guardar?"));
  await perguntar(dizer, { api, memoria, busca: boa });
  assert.equal(mexeu, 0);
});

test("agente: com PIN liberado a busca não sai da Anthropic", async () => {
  const google = { podeCriar: false };
  const com = apiFalsa(fim("ok")), sem = apiFalsa(fim("ok"));
  await perguntar(dizer, { api: com, google, busca: boa, liberado: true });
  await perguntar(dizer, { api: sem, google, busca: boa, liberado: false });
  assert.ok(nomes(com.pedidos[0]).includes("web_search") && !nomes(com.pedidos[0]).includes("buscar_web"));
  assert.ok(nomes(sem.pedidos[0]).includes("buscar_web") && !nomes(sem.pedidos[0]).includes("web_search"));
});
