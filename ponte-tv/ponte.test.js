import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { generateKeyPairSync, createVerify, randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import { Tv, pacoteMagico, SemPareamento } from "./tv.js";
import { Executor, validar } from "./comandos.js";
import { Fila, credencial } from "./nuvem.js";

// TV de mentira: mesma API da Samsung, numa porta só.
async function tvFalsa(t, { estado = "on", id = "uuid:tv", autoriza = true, apps = { 11101200001: "Netflix", 111299001912: "Outra coisa", 3201910019365: "Prime Video" } } = {}) {
  const tv = { estado, teclas: [], abertos: [], conexoes: [], acordada: 0 };
  const s = http.createServer((req, res) => {
    const app = /^\/api\/v2\/applications\/(.+)$/.exec(req.url)?.[1];
    if (tv.estado === "fora") return req.socket.destroy();
    if (app) {
      if (!apps[app]) { res.statusCode = 404; return res.end("{}"); }
      if (req.method === "POST") { tv.abertos.push(app); return res.end('{"ok":true}'); }
      return res.end(JSON.stringify({ id: app, name: apps[app] }));
    }
    res.end(JSON.stringify({ device: { type: "Samsung SmartTV", id, PowerState: tv.estado, wifiMac: "aa:bb:cc:dd:ee:ff" } }));
  });
  const ws = new WebSocketServer({ server: s });
  ws.on("connection", (c, req) => {
    tv.conexoes.push(new URL(req.url, "http://x").searchParams);
    c.send(JSON.stringify(autoriza ? { event: "ms.channel.connect", data: { token: 777 } } : { event: "ms.channel.unauthorized" }));
    c.on("message", (m) => {
      const tecla = JSON.parse(m).params.DataOfCmd;
      tv.teclas.push(tecla);
      if (tecla === "KEY_POWER") tv.estado = tv.estado === "on" ? "standby" : "on";
    });
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => { for (const c of ws.clients) c.terminate(); s.closeAllConnections(); s.close(); });
  const porta = s.address().port;
  const config = { ip: "127.0.0.1", mac: "aa:bb:cc:dd:ee:ff", id: "uuid:tv" };
  const controle = new Tv(config, { salvar: (c) => { tv.salvo = { ...c }; }, portas: { http: porta, ws: porta, seguro: false }, passo: 10, acordar: async () => { tv.acordada++; tv.aoAcordar?.(); } });
  return { tv, controle, config };
}
const pedido = (acao, extra = {}) => ({ id: randomUUID(), acao, ...extra });
async function rodar(controle, ...pedidos) {
  const avisos = [];
  const e = new Executor(controle, async (_, estado) => { avisos.push(estado); }, { espera: 1 });
  for (const p of pedidos) await e.receber(p, Date.now());
  return avisos;
}

test("pacote de acordar: 6 bytes FF e o MAC 16 vezes", () => {
  const p = pacoteMagico("AA:BB:CC:DD:EE:FF");
  assert.equal(p.length, 102);
  assert.equal(p.subarray(0, 12).toString("hex"), "ffffffffffffaabbccddeeff");
  assert.throws(() => pacoteMagico("aa:bb"));
});

test("pareamento guarda o token e usa nas próximas", async (t) => {
  const { tv, controle } = await tvFalsa(t);
  assert.equal(await controle.parear(), true);
  assert.equal(tv.salvo.token, "777");
  await controle.tecla("mudo");
  assert.equal(tv.conexoes[0].get("token"), null);
  assert.equal(tv.conexoes[1].get("token"), "777");
  assert.equal(Buffer.from(tv.conexoes[1].get("name"), "base64").toString(), "Alexa agente");
});

test("TV que não autoriza vira sem_pareamento", async (t) => {
  const { controle } = await tvFalsa(t, { autoriza: false });
  await assert.rejects(controle.tecla("mudo"), SemPareamento);
  assert.deepEqual(await rodar(controle, pedido("mudo")), ["sem_pareamento"]);
});

test("abrir: só o que a TV confirma pelo nome", async (t) => {
  const { tv, controle } = await tvFalsa(t);
  assert.deepEqual(await rodar(controle, pedido("abrir", { app: "netflix" }), pedido("abrir", { app: "prime_video" }), pedido("abrir", { app: "youtube" }), pedido("abrir", { app: "max" })), ["feito", "feito", "sem_aplicativo", "sem_aplicativo"]);
  assert.deepEqual(tv.abertos, ["11101200001", "3201910019365"]);
});

test("ligada não é desligada por engano", async (t) => {
  const { tv, controle } = await tvFalsa(t);
  assert.deepEqual(await rodar(controle, pedido("ligar")), ["ja_ligada"]);
  assert.deepEqual([tv.teclas, tv.acordada], [[], 0]);
});

test("em espera: avisa ligando, aperta uma vez só e abre o aplicativo", async (t) => {
  const { tv, controle } = await tvFalsa(t, { estado: "standby" });
  assert.deepEqual(await rodar(controle, pedido("abrir", { app: "netflix" })), ["ligando"]);
  assert.deepEqual(tv.teclas, ["KEY_POWER"]);
  assert.deepEqual(tv.abertos, ["11101200001"]);
});

test("desligada de vez: acorda pela rede", async (t) => {
  const { tv, controle } = await tvFalsa(t, { estado: "fora" });
  tv.aoAcordar = () => { if (tv.acordada === 3) tv.estado = "on"; };
  assert.deepEqual(await rodar(controle, pedido("ligar")), ["ligando"]);
  assert.equal(tv.estado, "on");
  assert.deepEqual(tv.teclas, []);
});

test("acordou em espera: um toque de ligar", async (t) => {
  const { tv, controle } = await tvFalsa(t, { estado: "fora" });
  tv.aoAcordar = () => { if (tv.estado === "fora") tv.estado = "standby"; };
  await rodar(controle, pedido("ligar"));
  assert.deepEqual([tv.estado, tv.teclas], ["on", ["KEY_POWER"]]);
});

test("com a TV desligada, o resto não faz nada", async (t) => {
  const { tv, controle } = await tvFalsa(t, { estado: "standby" });
  assert.deepEqual(await rodar(controle, pedido("desligar"), pedido("aumentar_volume", { vezes: 3 }), pedido("pausar")), ["desligada", "desligada", "desligada"]);
  assert.deepEqual(tv.teclas, []);
});

test("volume e desligar", async (t) => {
  const { tv, controle } = await tvFalsa(t);
  assert.deepEqual(await rodar(controle, pedido("diminuir_volume", { vezes: 3 }), pedido("desligar")), ["feito", "feito"]);
  assert.deepEqual(tv.teclas, ["KEY_VOLDOWN", "KEY_VOLDOWN", "KEY_VOLDOWN", "KEY_POWER"]);
});

test("outro aparelho no mesmo IP não é tratado como a TV", async (t) => {
  const { controle } = await tvFalsa(t, { id: "uuid:vizinha" });
  assert.equal(await controle.estado(), "fora");
});

test("pedido repetido, velho ou inválido é ignorado", async (t) => {
  const { tv, controle } = await tvFalsa(t);
  const e = new Executor(controle, async () => {});
  const p = pedido("mudo");
  await e.receber(p, Date.now());
  await e.receber(p, Date.now());
  await e.receber(pedido("mudo"), Date.now() - 60_000);
  await e.receber(pedido("mudo"), NaN);
  await e.receber(null, Date.now());
  assert.deepEqual(tv.teclas, ["KEY_MUTE"]);
  for (const ruim of [pedido("formatar"), pedido("abrir", { app: "toString" }), pedido("abrir"), { id: "1", acao: "ligar" }]) assert.equal(validar(ruim), null);
  assert.equal(validar(pedido("aumentar_volume", { vezes: 999 })).vezes, 15);
  assert.equal(validar(pedido("aumentar_volume", { vezes: "netflix" })).vezes, 1);
});

test("um erro não trava os pedidos seguintes", async () => {
  const avisos = [];
  const tv = { estado: async () => "ligada", tecla: async (a) => { if (a === "mudo") throw new Error("caiu"); } };
  const e = new Executor(tv, async (_, s) => { avisos.push(s); });
  await e.receber(pedido("mudo"), Date.now());
  await e.receber(pedido("pausar"), Date.now());
  assert.deepEqual(avisos, ["erro", "feito"]);
});

test("fila: credencial assinada, confirma e lê", async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const chave = { private_key: privateKey, private_key_id: "k", client_email: "ponte@x", project_id: "p" };
  const [a, b, c] = credencial(chave).split(".");
  assert.ok(createVerify("RSA-SHA256").update(`${a}.${b}`).verify(publicKey, c, "base64url"));
  assert.equal(JSON.parse(Buffer.from(b, "base64url")).aud, "https://pubsub.googleapis.com/");
  const original = globalThis.fetch, urls = [];
  t.after(() => { globalThis.fetch = original; });
  const msg = (data) => ({ ackId: "a", message: { data: Buffer.from(data).toString("base64"), publishTime: "2026-11-25T12:00:00Z" } });
  globalThis.fetch = async (u) => { urls.push(String(u)); return new Response(JSON.stringify(urls.length === 1 ? { receivedMessages: [msg('{"acao":"ligar"}'), msg("lixo")] } : {})); };
  const lidos = await new Fila(chave, "tv-ponte").proximos();
  assert.deepEqual(lidos.map((x) => x.dados), [{ acao: "ligar" }, null]);
  assert.equal(lidos[0].quando, Date.parse("2026-11-25T12:00:00Z"));
  assert.deepEqual(urls.map((u) => u.split("/").pop()), ["tv-ponte:pull", "tv-ponte:acknowledge"]);
});
