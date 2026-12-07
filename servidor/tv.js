// Manda pedidos para a ponte da TV (ponte-tv/, que roda em casa) por uma fila do Pub/Sub.
// A ponte responde em POST /tv/<id>; o id é aleatório, vale uma vez e some em segundos.
import { randomUUID } from "node:crypto";
import { tokenDoServico } from "./memoria.js";

const ESPERA_MS = 4000;
const esperando = new Map();

export const FRASES = {
  feito: "Feito.",
  ligando: "A TV estava desligada e está ligando agora; se foi pedido um aplicativo, ele abre em seguida.",
  ja_ligada: "A TV já estava ligada.",
  desligada: "A TV está desligada, então nada foi feito.",
  sem_aplicativo: "A TV não tem esse aplicativo instalado, ou ele não foi reconhecido.",
  sem_pareamento: "A TV não autorizou o controle; é preciso parear de novo.",
  erro: "A TV não respondeu ao comando.",
  sem_ponte: "O computador ou celular da casa que repassa os comandos para a TV não respondeu; ele (não a TV) deve estar desligado ou sem internet. Não dá para saber se o comando chegou.",
};

// Devolve false se ninguém espera esse id.
export function receberResposta(id, estado) {
  const entregar = esperando.get(id);
  if (!entregar || !Object.hasOwn(FRASES, estado)) return false;
  esperando.delete(id);
  entregar(estado);
  return true;
}

export const aguardando = () => [...esperando.keys()]; // para os testes

export function controleDaTv({ projeto, topico = "tv-comandos", token = tokenDoServico, espera = ESPERA_MS }) {
  return async ({ acao, app, vezes }) => {
    const id = randomUUID();
    const resposta = new Promise((ok) => {
      esperando.set(id, ok);
      setTimeout(() => { if (esperando.delete(id)) ok("sem_ponte"); }, espera);
    });
    try {
      const r = await fetch(`https://pubsub.googleapis.com/v1/projects/${projeto}/topics/${topico}:publish`, {
        method: "POST",
        headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ data: Buffer.from(JSON.stringify({ id, acao, app, vezes })).toString("base64") }] }),
        signal: AbortSignal.timeout(3000),
      });
      if (!r.ok) throw new Error(`Pub/Sub publicar: ${r.status}`);
    } catch (e) {
      esperando.delete(id);
      throw e;
    }
    return FRASES[await resposta];
  };
}
