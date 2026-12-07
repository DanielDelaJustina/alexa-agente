// Endpoint HTTPS da skill (Cloud Run function). Só aceita pedidos assinados pela Amazon para a nossa skill.
import functions from "@google-cloud/functions-framework";
import verificadores from "ask-sdk-express-adapter";
import { tratar, responder, pendentes, whatsPadrao } from "./alexa.js";
import { chaveConfere } from "./whats.js";
import { PedidoInvalido } from "./memoria.js";
import { receberResposta } from "./tv.js";

const assinatura = new verificadores.SkillRequestSignatureVerifier();
const horario = new verificadores.TimestampVerifier();

async function autorizado(req) {
  const corpo = req.rawBody?.toString("utf8");
  if (!corpo) throw new Error("sem corpo");
  await assinatura.verify(corpo, req.headers);
  await horario.verify(corpo);
  const envelope = JSON.parse(corpo);
  const id = envelope.context?.System?.application?.applicationId;
  if (!process.env.SKILL_ID || id !== process.env.SKILL_ID) throw new Error("skill desconhecida");
  return envelope;
}

// O Cloud Run corta a CPU quando não há pedido aberto. Enquanto uma pergunta demora, o serviço
// chama a si mesmo em /manter/<id> e esse pedido fica aberto até a resposta chegar.
// Sem um id em andamento (aleatório, dura minutos) a rota responde 404 na hora.
function manter(id) {
  if (!process.env.SERVICO_URL) return;
  fetch(`${process.env.SERVICO_URL}/manter/${id}`, { signal: AbortSignal.timeout(60_000) }).catch((e) => console.warn("manter:", e.message));
}

functions.http("alexa", async (req, res) => {
  const inicio = Date.now();
  const id = /^\/manter\/([0-9a-f-]{36})$/.exec(req.path)?.[1];
  if (req.method === "GET" && id) {
    const pendente = pendentes.get(id);
    if (!pendente) return res.status(404).end();
    await pendente.promessa;
    return res.status(204).end();
  }
  if (req.method !== "POST") return res.status(405).end();
  // Rotas do app do celular: só com a chave dele.
  const rotaWhats = /^\/whats\/(mensagens|aparelho|resultado\/([0-9a-f-]{36}))$/.exec(req.path);
  if (rotaWhats) {
    if (!whatsPadrao || !chaveConfere(req.get("x-chave"), process.env.WHATS_CHAVE)) return res.status(403).end();
    try {
      if (rotaWhats[1] === "mensagens") return res.json({ novas: await whatsPadrao.receber(req.body) });
      if (rotaWhats[1] === "aparelho") { await whatsPadrao.registrarAparelho(req.body?.token); return res.status(204).end(); }
      return res.status(whatsPadrao.resultado(rotaWhats[2], req.body?.estado) ? 204 : 404).end();
    } catch (e) {
      if (e instanceof PedidoInvalido) return res.status(400).end();
      console.error("whats:", e.message);
      return res.status(500).end();
    }
  }
  const pedidoTv = /^\/tv\/([0-9a-f-]{36})$/.exec(req.path)?.[1];
  if (pedidoTv) return res.status(receberResposta(pedidoTv, req.body?.estado) ? 204 : 404).end();
  let envelope;
  try {
    envelope = await autorizado(req);
  } catch (e) {
    console.warn("recusado:", e.message);
    return res.status(400).end();
  }
  try {
    const r = await tratar(envelope, { manter });
    // O log não guarda o que foi dito, só a intenção e o tempo.
    const { type: tipo, intent, reason: motivo, error: erro } = envelope.request;
    console.log(JSON.stringify({ tipo, intencao: intent?.name, motivo, erro, vozConhecida: !!envelope.context?.System?.person?.personId, ms: Date.now() - inicio }));
    res.json(r);
  } catch (e) {
    console.error(e);
    res.json(responder("Deu um erro aqui. Tenta de novo?"));
  }
});
