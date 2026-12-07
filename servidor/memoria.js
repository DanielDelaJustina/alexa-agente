// Memória da casa: uma lista curta de fatos que vale entre conversas.
// Cada fato: { id, texto, em: "AAAA-MM-DD", ate?: "AAAA-MM-DD" }. Passado o dia "ate", o fato some.
const MAX_FATOS = 100;
const MAX_TEXTO = 300;
const FUSO = "America/Sao_Paulo";

export const hoje = (data = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(data);

export class ConflitoDeGravacao extends Error {}
export class PedidoInvalido extends Error {}

// ---- Firestore por REST (a biblioteca oficial deixaria o servidor mais lento para acordar) ----
export function depositoFirestore({ projeto, token = tokenDoServico, documento = "memoria/casa" }) {
  const url = `https://firestore.googleapis.com/v1/projects/${projeto}/databases/(default)/documents/${documento}`;
  const chamar = async (endereco, opcoes = {}) => fetch(endereco, {
    ...opcoes,
    headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(4000),
  });
  return {
    async ler() {
      const r = await chamar(url);
      if (r.status === 404) {
        // 404 também vem quando o banco não existe; nesse caso é erro, não memória vazia.
        if (/database .*does not exist/i.test(await r.text())) throw new Error("Firestore: banco não existe");
        return { fatos: [], versao: null };
      }
      if (!r.ok) throw new Error(`Firestore ler: ${r.status}`);
      const doc = await r.json();
      return { fatos: JSON.parse(doc.fields?.fatos?.stringValue ?? "[]"), versao: doc.updateTime };
    },
    async gravar(fatos, versao) {
      const condicao = versao ? `currentDocument.updateTime=${encodeURIComponent(versao)}` : "currentDocument.exists=false";
      const r = await chamar(`${url}?${condicao}`, { method: "PATCH", body: JSON.stringify({ fields: { fatos: { stringValue: JSON.stringify(fatos) } } }) });
      if (r.ok) return (await r.json()).updateTime;
      const status = (await r.json().catch(() => ({}))).error?.status;
      if (["FAILED_PRECONDITION", "ALREADY_EXISTS", "ABORTED"].includes(status)) throw new ConflitoDeGravacao(status);
      throw new Error(`Firestore gravar: ${r.status}`);
    },
  };
}

let credencial;
export async function tokenDoServico() {
  if (credencial && Date.now() < credencial.vence) return credencial.valor;
  const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(2000) });
  if (!r.ok) throw new Error(`token: ${r.status}`);
  const t = await r.json();
  credencial = { valor: t.access_token, vence: Date.now() + (t.expires_in - 120) * 1000 };
  return credencial.valor;
}

// ---- regras ----
function validarTexto(texto) {
  const limpo = typeof texto === "string" ? texto.replace(/\s+/g, " ").trim() : "";
  if (!limpo) throw new PedidoInvalido("texto vazio");
  if (limpo.length > MAX_TEXTO) throw new PedidoInvalido(`texto longo demais, resuma em até ${MAX_TEXTO} letras`);
  return limpo;
}

function validarData(ate) {
  if (ate === undefined || ate === null || ate === "") return undefined;
  const d = typeof ate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ate) ? new Date(`${ate}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== ate) throw new PedidoInvalido("data inválida, use AAAA-MM-DD");
  if (ate < hoje()) throw new PedidoInvalido(`a data ${ate} já passou; hoje é ${hoje()}`);
  return ate;
}

const achar = (fatos, id) => {
  const i = fatos.findIndex((f) => f.id === id);
  if (i < 0) throw new PedidoInvalido(`não existe o item ${id}`);
  return i;
};

export class Memoria {
  #deposito; #estado = null; #fila = Promise.resolve();
  constructor(deposito) { this.#deposito = deposito; }

  async #carregar(forcar = false) {
    if (forcar || !this.#estado) this.#estado = await this.#deposito.ler();
    return this.#estado;
  }

  // Relê do banco (ao abrir a skill), depois das gravações que já estiverem na fila.
  recarregar() {
    const tarefa = this.#fila.then(() => this.#carregar(true));
    this.#fila = tarefa.catch(() => {});
    return tarefa;
  }

  async listar() {
    await this.#fila;
    return this.#validos();
  }

  async #validos() {
    const { fatos } = await this.#carregar();
    const dia = hoje();
    return fatos.filter((f) => !f.ate || f.ate >= dia);
  }

  // Uma alteração por vez; se outra cópia do servidor gravou antes, relê e tenta de novo.
  #alterar(mudar) {
    const tarefa = this.#fila.then(async () => {
      for (let tentativa = 0; ; tentativa++) {
        await this.#carregar(tentativa > 0);
        const fatos = structuredClone(await this.#validos()); // já descarta os vencidos
        const resultado = mudar(fatos);
        try {
          const versao = await this.#deposito.gravar(fatos, this.#estado.versao);
          this.#estado = { fatos, versao };
          return resultado;
        } catch (e) {
          if (!(e instanceof ConflitoDeGravacao) || tentativa >= 2) {
            this.#estado = null; // não sabemos o que ficou gravado: reler na próxima
            throw e;
          }
        }
      }
    });
    this.#fila = tarefa.catch(() => {});
    return tarefa;
  }

  lembrar({ texto, ate }) {
    return this.#alterar((fatos) => {
      if (fatos.length >= MAX_FATOS) throw new PedidoInvalido("a memória está cheia; é preciso esquecer algo antes");
      const id = fatos.reduce((m, f) => Math.max(m, f.id), 0) + 1;
      const validade = validarData(ate);
      fatos.push({ id, texto: validarTexto(texto), em: hoje(), ...(validade && { ate: validade }) });
      return `Guardado como item ${id}.`;
    });
  }

  alterar({ id, texto, ate }) {
    return this.#alterar((fatos) => {
      const i = achar(fatos, id);
      const validade = ate === undefined ? fatos[i].ate : validarData(ate);
      fatos[i] = { id, texto: validarTexto(texto), em: hoje(), ...(validade && { ate: validade }) };
      return `Item ${id} alterado.`;
    });
  }

  esquecer({ ids }) {
    return this.#alterar((fatos) => {
      if (!Array.isArray(ids) || ids.length === 0) throw new PedidoInvalido("diga quais itens");
      for (const id of new Set(ids)) fatos.splice(achar(fatos, id), 1);
      return `Esquecido: ${[...new Set(ids)].join(", ")}.`;
    });
  }
}
