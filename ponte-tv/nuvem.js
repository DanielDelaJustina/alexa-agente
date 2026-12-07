// Recebe os pedidos por uma fila do Pub/Sub. A conexão sai da casa; nenhuma porta é aberta no roteador.
import { createSign } from "node:crypto";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

export function credencial(chave, agora = Math.floor(Date.now() / 1000)) {
  const corpo = `${b64({ alg: "RS256", typ: "JWT", kid: chave.private_key_id })}.${b64({ iss: chave.client_email, sub: chave.client_email, aud: "https://pubsub.googleapis.com/", iat: agora, exp: agora + 3600 })}`;
  return `${corpo}.${createSign("RSA-SHA256").update(corpo).sign(chave.private_key, "base64url")}`;
}

export class Fila {
  #chave; #url; #token; #vence = 0;
  constructor(chave, assinatura) {
    this.#chave = chave;
    this.#url = `https://pubsub.googleapis.com/v1/projects/${chave.project_id}/subscriptions/${assinatura}`;
  }

  async #chamar(acao, corpo, prazo) {
    if (Date.now() > this.#vence) { this.#token = credencial(this.#chave); this.#vence = Date.now() + 50 * 60_000; }
    const r = await fetch(`${this.#url}:${acao}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(prazo),
    });
    if (!r.ok) { this.#vence = 0; throw new Error(`Pub/Sub ${acao}: ${r.status}`); }
    return r.json();
  }

  // Espera até chegar algo (ou o Google devolver vazio) e já confirma: pedido de TV não se repete depois.
  async proximos() {
    const { receivedMessages: lista = [] } = await this.#chamar("pull", { maxMessages: 10 }, 120_000);
    if (lista.length) this.#chamar("acknowledge", { ackIds: lista.map((m) => m.ackId) }, 10_000).catch((e) => console.error(e.message));
    return lista.map((m) => {
      let dados = null;
      try { dados = JSON.parse(Buffer.from(m.message.data ?? "", "base64").toString()); } catch { /* ignorado adiante */ }
      return { dados, quando: Date.parse(m.message.publishTime) };
    });
  }
}
