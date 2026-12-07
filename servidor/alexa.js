// Conversa pela Alexa: transforma cada pedido em pergunta ao agente e cuida do limite de tempo.
import { randomUUID } from "node:crypto";
import { fraseDaIntencao } from "./palavras.js";
import { perguntar as perguntarAoAgente } from "./agente.js";
import { Memoria, PedidoInvalido, depositoFirestore } from "./memoria.js";
import { AcessoVencido, Google } from "./google.js";
import { Busca } from "./busca.js";
import { controleDaTv } from "./tv.js";
import { Casa, estadoFirestore } from "./casa.js";
import { Whats, depositoWhats, avisoFirebase, FRASES_ENVIO } from "./whats.js";
import { ABERTURA_DA_MANHA } from "./agente.js";
import { conferirPin, digitosDaFala, pinBloqueado } from "./pin.js";

// A Alexa documenta cerca de 8 s no total; passou disso, a resposta fica para o turno seguinte.
const PRAZO_MS = 6500;
const LIMITE_DIA = Number(process.env.LIMITE_DIA) || 100;
const TURNOS_GUARDADOS = 12;

// Sem PROJETO (testes, máquina local) o agente roda sem memória.
const memoria = process.env.PROJETO ? new Memoria(depositoFirestore({ projeto: process.env.PROJETO })) : undefined;
// Sem GOOGLE_ACESSO (segredo criado por infra/autorizar-google.mjs) não há e-mail nem agenda.
function lerAcesso() {
  if (!process.env.GOOGLE_ACESSO) return null;
  try {
    const a = JSON.parse(process.env.GOOGLE_ACESSO);
    if (/^\d{4,8}$/.test(a.pin)) return a;
  } catch { /* cai no aviso abaixo */ }
  console.error("GOOGLE_ACESSO inválido: e-mail e agenda desligados"); // sem PIN válido, melhor fechado
  return null;
}
const acesso = lerAcesso();
const google = acesso ? new Google(acesso) : undefined;
// Sem TAVILY_API_KEY a busca continua sendo a da Claude, paga.
const busca = process.env.TAVILY_API_KEY ? new Busca(process.env.TAVILY_API_KEY.trim()) : undefined;
// Só depois de criar a ponte (infra/criar-ponte-tv.ps1) o agente sabe que tem TV.
const tv = process.env.TV && process.env.PROJETO ? controleDaTv({ projeto: process.env.PROJETO }) : undefined;
// O "liberado" daqui é só o PIN dito nesta conversa.
// Só com a chave do app (infra/criar-whats.mjs) existe WhatsApp.
export const whatsPadrao = process.env.WHATS_CHAVE && process.env.PROJETO ? new Whats(depositoWhats({ projeto: process.env.PROJETO }), { avisar: avisoFirebase({ projeto: process.env.PROJETO }) }) : undefined;
const completo = (mensagens, { liberado, quem, apresentar }) => perguntarAoAgente(mensagens, { memoria, google, busca, tv, whats: whatsPadrao, liberado, quem, apresentar });
// Nomes das vozes e a marca da conversa da manhã.
const casaPadrao = process.env.PROJETO ? new Casa(estadoFirestore({ projeto: process.env.PROJETO })) : undefined;
const [MANHA_DE, MANHA_ATE] = (process.env.MANHA || "6-11").split("-").map(Number);

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const NUMEROS = { um: 1, dois: 2, três: 3, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };

// Com ouvir=true o microfone reabre e a próxima frase inteira vem no campo "fala".
export function responder(texto, { ouvir = true, sessao = {} } = {}) {
  const r = { outputSpeech: { type: "PlainText", text: texto }, shouldEndSession: !ouvir };
  if (ouvir) {
    r.reprompt = { outputSpeech: { type: "PlainText", text: "Quer mais alguma coisa?" } };
    r.directives = [{
      type: "Dialog.ElicitSlot",
      slotToElicit: "fala",
      updatedIntent: { name: "FalaIntent", confirmationStatus: "NONE", slots: { fala: { name: "fala", confirmationStatus: "NONE" } } },
    }];
  }
  return { version: "1.0", sessionAttributes: sessao, response: r };
}

// "teste demora sete": espera N segundos, para medir o limite real de resposta no aparelho.
export function segundosDeTeste(frase) {
  const m = /^(?:teste )(?:de )?demora (?:de )?(\S+)/i.exec(frase);
  if (!m) return null;
  const n = NUMEROS[m[1].toLowerCase()] ?? Number(m[1]);
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), 12) : null;
}

const SAIDAS = /^(tchau|obrigad[oa]|não|não,? obrigad[oa]|só isso|pode parar|parar|pare|encerrar|sair|chega)[.!]?$/i;
const CONTINUA = /^(sim|quero|quero sim|pode|pode sim|pode continuar|pode falar|continua|continue|claro|ok|aham|isso|espero|e aí|já achou|achou|tá|tá bom)[.!?]?$/i;
const CONFIRMA = /^(sim|confirma|confirmo|confirmado|confirmar|pode|pode sim|sim pode|pode marcar|sim pode marcar|marca|marque|pode confirmar|quero|quero sim|sim confirma|sim confirmo|isso|isso mesmo|claro|com certeza|ok|pode mandar|sim pode mandar|manda|pode enviar|envia|sim envia|sim manda)[.!]?$/i;
const DESISTE = /^(não|não precisa|deixa|deixa pra lá|esquece|cancela)[.!]?$/i;

// Perguntas em andamento. Ficam na memória porque o serviço roda com uma instância só;
// se ela reiniciar no meio, a pergunta se perde e a pessoa é avisada.
export const pendentes = new Map();
let uso = { dia: "", perguntas: 0 };

function dentroDoLimite() {
  const dia = new Date().toISOString().slice(0, 10);
  if (uso.dia !== dia) uso = { dia, perguntas: 0 };
  return ++uso.perguntas <= LIMITE_DIA;
}

function comecar(mensagens, perguntar, liberado, extra = {}) {
  const id = randomUUID();
  const inicio = Date.now();
  const promessa = perguntar(mensagens, { liberado, ...extra }).then(
    (r) => {
      console.log(JSON.stringify({ tipo: "agente", ms: Date.now() - inicio, buscas: r.buscas, gratis: r.gratis, alteracoes: r.alteracoes, precisaPin: r.precisaPin, proposta: !!r.proposta }));
      return r;
    },
    (e) => {
      console.error("agente:", e.status ?? "", e.name, e.message);
      return { texto: "Não consegui falar com a inteligência agora. Tenta de novo daqui a pouco." };
    },
  );
  pendentes.set(id, { promessa, mensagens });
  setTimeout(() => pendentes.delete(id), 5 * 60_000).unref();
  return id;
}

// Espera a resposta até o prazo. Se não der, guarda o id na sessão e oferece esperar mais.
async function entregar(id, { manter, prazo, liberado }) {
  const { promessa, mensagens } = pendentes.get(id);
  manter?.(id);
  const fixo = liberado ? { liberado } : {};
  const r = await Promise.race([promessa, dormir(prazo).then(() => null)]);
  if (r === null) return responder("Ainda estou pesquisando. Quer que eu continue?", { sessao: { historico: mensagens.slice(0, -1), pendente: id, ...fixo } });
  pendentes.delete(id);
  if (r.precisaPin) {
    if (pinBloqueado()) return responder("O PIN foi errado vezes demais hoje. E-mail e agenda ficam bloqueados até amanhã.", { sessao: { historico: mensagens.slice(0, -1) } });
    return responder("Para ver e-mail e agenda, diga seu PIN, um número de cada vez.", { sessao: { historico: mensagens.slice(0, -1), aguardaPin: mensagens.at(-1).content } });
  }
  const { texto } = r;
  const historico = [...mensagens, { role: "assistant", content: texto }].slice(-TURNOS_GUARDADOS);
  return responder(texto, { sessao: { historico, ...(r.proposta && { proposta: r.proposta }), ...fixo } });
}

async function executarProposta({ proposta, frase, historico, criar, enviar, enviarWhats, fixo }) {
  const inicio = Date.now(), email = proposta.tipo === "email";
  let texto, tentarDeNovo = false;
  if (proposta.tipo === "whats") {
    // Sem nova tentativa automática: não há como saber se a primeira saiu.
    try {
      const estado = await enviarWhats(proposta);
      texto = estado ? FRASES_ENVIO[estado] : "O celular não confirmou a tempo. Pode ter saído; confira no WhatsApp antes de pedir de novo.";
    } catch (e) {
      console.error("whats:", e.name, e.message);
      texto = e instanceof PedidoInvalido ? `Não enviei: ${e.message}.` : "Não consegui falar com o celular agora; nada foi enviado.";
    }
    console.log(JSON.stringify({ tipo: "whats", ok: texto.startsWith("Pronto"), ms: Date.now() - inicio }));
    const novo = [...historico, { role: "user", content: frase }, { role: "assistant", content: texto }].slice(-TURNOS_GUARDADOS);
    return responder(texto, { sessao: { historico: novo, ...fixo } });
  }
  try {
    await (email ? enviar(proposta) : criar(proposta));
    texto = email ? "Pronto, e-mail enviado." : "Pronto, está na agenda.";
  } catch (e) {
    console.error(email ? "envio:" : "evento:", e.name, e.message);
    tentarDeNovo = !(e instanceof AcessoVencido) && !(e instanceof PedidoInvalido);
    const verbo = email ? "enviei" : "gravei";
    if (e instanceof AcessoVencido) texto = `Não ${verbo}: falta autorizar o Google de novo pelo computador.`;
    else if (e instanceof PedidoInvalido) texto = `Não ${verbo}: ${e.message}.`;
    else texto = email ? "Não tenho certeza se o e-mail saiu. Quer que eu tente de novo? Eu confiro antes, para não mandar duas vezes." : "Não tenho certeza se gravou. Quer que eu tente de novo? Não vai duplicar.";
  }
  console.log(JSON.stringify({ tipo: email ? "envio" : "evento", ok: texto.startsWith("Pronto"), ms: Date.now() - inicio }));
  const novo = [...historico, { role: "user", content: frase }, { role: "assistant", content: texto }].slice(-TURNOS_GUARDADOS);
  return responder(texto, { sessao: { historico: novo, ...(tentarDeNovo && { proposta: email ? { ...proposta, tentativa: true } : proposta }), ...fixo } });
}

export async function tratar(envelope, { perguntar = completo, casa = casaPadrao, pin = acesso?.pin, criar = (p) => google.criarEvento(p), enviar = (p) => google.enviarEmail(p), whats = whatsPadrao, enviarWhats = (p) => whats.enviar(p), manter, prazo = PRAZO_MS, esperar = dormir } = {}) {
  const req = envelope.request;
  // Quem fala, se a Alexa reconheceu a voz (precisa da personalização ligada na skill e no app).
  const voz = envelope.context?.System?.person?.personId;
  const nomeDaVoz = voz && casa ? await casa.nomeDe(voz).catch((e) => console.error("casa:", e.message)) : undefined;
  const extra = { quem: { voz: !!voz, nome: nomeDaVoz }, ...(voz && casa && { apresentar: (n) => casa.apresentar(voz, n) }) };
  if (req.type === "LaunchRequest") {
    memoria?.recarregar().catch((e) => console.error("memória:", e.message)); // adianta a leitura e vê mudanças feitas no console
    // A primeira abertura da manhã (pela rotina das 9h, por exemplo) já começa a conversa.
    const manha = await casa?.primeiraDaManha({ de: MANHA_DE, ate: MANHA_ATE }).catch((e) => { console.error("casa:", e.message); return false; });
    if (manha && dentroDoLimite()) return entregar(comecar([{ role: "user", content: ABERTURA_DA_MANHA }], perguntar, false, extra), { manter, prazo, liberado: false });
    const novas = await whats?.naoLidas().catch(() => 0);
    const aviso = novas ? ` Tem ${novas === 1 ? "uma mensagem nova" : `${novas} mensagens novas`} no WhatsApp.` : "";
    return responder(`${nomeDaVoz ? `Oi, ${nomeDaVoz}!` : "Oi!"}${aviso} Pode perguntar.`);
  }
  if (req.type !== "IntentRequest") return { version: "1.0", response: {} }; // SessionEndedRequest e afins

  const { historico = [], pendente, aguardaPin, proposta, liberado: jaLiberado } = envelope.session?.attributes ?? {};
  const liberado = !pin || jaLiberado === true; // vale até o fim desta conversa
  const fixo = jaLiberado === true ? { liberado: true } : {};
  const sessao = { historico, ...(pendente && { pendente }), ...(aguardaPin && { aguardaPin }), ...(proposta && { proposta }), ...fixo };
  const opcoes = { manter, prazo, liberado: jaLiberado === true };
  const nome = req.intent.name;
  if (["AMAZON.StopIntent", "AMAZON.CancelIntent", "AMAZON.NavigateHomeIntent"].includes(nome)) return responder("Até mais!", { ouvir: false });
  if (nome === "AMAZON.HelpIntent") return responder("Pergunte o que quiser, que eu pesquiso na internet se precisar. Também posso guardar, mudar e esquecer coisas na memória. Para sair, diga: tchau.", { sessao });
  if (nome === "AMAZON.FallbackIntent") return responder("Não peguei essa. Pode repetir?", { sessao });

  const frase = fraseDaIntencao(nome, req.intent.slots?.fala?.value ?? "");
  if (!frase) return responder("Pode falar.", { sessao });

  if (aguardaPin) {
    const digitos = digitosDaFala(frase);
    if (!digitos || digitos.length < 4) return responder("Tudo bem, deixei o e-mail e a agenda fechados. O que mais?", { sessao: { historico } });
    if (!pin || !conferirPin(digitos, pin)) return responder("PIN errado.", { ouvir: false });
    if (!dentroDoLimite()) return responder("Chegamos ao limite de perguntas de hoje.", { ouvir: false });
    return entregar(comecar([...historico, { role: "user", content: aguardaPin }], perguntar, true, extra), { manter, prazo, liberado: true });
  }
  // A proposta vale só para a resposta seguinte: "sim" grava; qualquer outra coisa descarta.
  if (proposta && liberado) {
    if (CONFIRMA.test(frase)) return executarProposta({ proposta, frase, historico, criar, enviar, enviarWhats, fixo });
    if (DESISTE.test(frase)) return responder(proposta.tipo !== undefined ? "Tudo bem, não enviei. O que mais?" : "Tudo bem, não marquei. O que mais?", { sessao: { historico, ...fixo } });
  }
  if (pendente) {
    if (DESISTE.test(frase)) return responder("Tudo bem. O que mais?", { sessao: { historico, ...fixo } });
    if (CONTINUA.test(frase)) {
      if (!pendentes.has(pendente)) return responder("Perdi essa pesquisa. Pode perguntar de novo?", { sessao: { historico, ...fixo } });
      return entregar(pendente, opcoes);
    }
  }
  if (SAIDAS.test(frase)) return responder("Até mais!", { ouvir: false });

  const s = segundosDeTeste(frase);
  if (s !== null) {
    await esperar(s * 1000);
    return responder(`Esperei ${s} segundos e ainda deu tempo.`, { sessao });
  }

  if (!dentroDoLimite()) return responder("Chegamos ao limite de perguntas de hoje.", { ouvir: false });
  const id = comecar([...historico, { role: "user", content: frase }], perguntar, liberado, extra);
  return entregar(id, opcoes);
}
