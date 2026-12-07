// Proposta de e-mail: o modelo só propõe; o código acha o destinatário, monta a frase que a Alexa lê
// e, depois do "sim", envia exatamente o que foi lido.
import { randomUUID } from "node:crypto";
import { PedidoInvalido } from "./memoria.js";

const ENDERECO = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const ROBO = /^(no-?reply|do-?not-?reply|nao-?responda|naoresponda|mailer-daemon|postmaster|notifica[cç](ao|oes)|notifications?|bounce)/i;

const limpo = (t, max, nome) => {
  const s = typeof t === "string" ? t.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" ? "\n" : " ")).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : "";
  if (s.length > max) throw new PedidoInvalido(`${nome} longo demais, use até ${max} letras`);
  return s;
};
export const semAcento = (t) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const ehEndereco = (t) => ENDERECO.test(t);
export const ehRobo = (endereco) => ROBO.test(endereco.split("@")[0]);

// "João Silva <joao@x.com>, maria@y.com" vira [{ nome, endereco }].
export function enderecosDoCabecalho(valor = "") {
  const achados = [];
  for (const m of valor.matchAll(/(?:(?:"([^"]*)"|([^,<"]*?))\s*<([^>]+)>|([^\s,<>"]+@[^\s,<>"]+))/g)) {
    const endereco = (m[3] ?? m[4] ?? "").trim().toLowerCase();
    if (ENDERECO.test(endereco)) achados.push({ nome: (m[1] ?? m[2] ?? "").trim(), endereco });
  }
  return achados;
}

export const mesmoTexto = (a, b) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

// Também roda de novo na hora de enviar, sobre o que voltou da sessão.
export function validarEmail({ id, para, nome, assunto, texto, fio, emResposta, tentativa }) {
  const e = { id: id ?? randomUUID().replaceAll("-", ""), para: String(para ?? "").trim().toLowerCase(), nome: limpo(nome ?? "", 80, "nome"), assunto: limpo(assunto, 120, "assunto").replace(/\n/g, " "), texto: limpo(texto, 1500, "texto") };
  if (!/^[0-9a-f]{32}$/.test(e.id)) throw new PedidoInvalido("identificação inválida");
  if (!ENDERECO.test(e.para)) throw new PedidoInvalido("endereço inválido");
  if (!e.assunto) throw new PedidoInvalido("falta o assunto");
  if (!e.texto) throw new PedidoInvalido("falta o texto");
  if (tentativa === true) e.tentativa = true;
  if (fio !== undefined) {
    if (!/^[0-9a-f]{1,40}$/i.test(fio) || !/^<[^<>\s]{3,300}>$/.test(emResposta ?? "")) throw new PedidoInvalido("resposta inválida");
    Object.assign(e, { fio, emResposta });
  }
  return e;
}

// O endereço é lido por inteiro: é a única forma de quem ouve perceber que foi para a pessoa errada.
export function fraseDoEmail(e) {
  const quem = e.nome ? `${e.nome}, no endereço ${e.para}` : e.para;
  return `Vou ${e.fio ? "responder" : "mandar um e-mail"} para ${quem}. Assunto: ${e.assunto}. Texto: ${e.texto.replace(/\s*\n+\s*/g, " ")} Confirma o envio?`;
}

const palavra = (t) => `=?UTF-8?B?${Buffer.from(t).toString("base64")}?=`;
// Mensagem no formato que o Gmail espera (RFC 2822 em base64url). O Gmail põe o Message-ID dele.
export function mensagemCrua(e) {
  const linhas = [
    `To: ${e.nome ? `${palavra(e.nome)} ` : ""}<${e.para}>`,
    `Subject: ${palavra(e.assunto)}`,
    ...(e.emResposta ? [`In-Reply-To: ${e.emResposta}`, `References: ${e.emResposta}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(e.texto.replace(/\r?\n/g, "\r\n")).toString("base64").replace(/.{76}/g, "$&\r\n"),
  ];
  return Buffer.from(linhas.join("\r\n")).toString("base64url");
}
