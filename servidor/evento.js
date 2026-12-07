// Proposta de evento: o modelo só propõe; este código valida, monta a frase que a Alexa lê
// e, depois do "sim", grava exatamente o que foi lido.
import { randomUUID } from "node:crypto";
import { PedidoInvalido, hoje } from "./memoria.js";

const FUSO = "America/Sao_Paulo";
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutos = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3));
const emHora = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function dataExiste(d) {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

const limpo = (t, max, nome) => {
  const s = typeof t === "string" ? t.replace(/https?:\/\/\S+/gi, "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim() : "";
  if (s.length > max) throw new PedidoInvalido(`${nome} longo demais, use até ${max} letras`);
  return s;
};

// Também roda de novo na hora de gravar, sobre o que voltou da sessão.
export function validarEvento({ id, titulo, data, inicio, fim, local, lembrete_minutos }) {
  const e = { id: id ?? randomUUID().replaceAll("-", ""), titulo: limpo(titulo, 100, "título"), data };
  if (!/^[0-9a-f]{32}$/.test(e.id)) throw new PedidoInvalido("identificação inválida");
  if (!e.titulo) throw new PedidoInvalido("falta o título");
  if (!dataExiste(data)) throw new PedidoInvalido("data inválida, use AAAA-MM-DD");
  if (data < hoje()) throw new PedidoInvalido(`a data ${data} já passou; hoje é ${hoje()}`);
  if (inicio) {
    if (!HORA.test(inicio)) throw new PedidoInvalido("hora inválida, use HH:MM");
    const padrao = Math.min(minutos(inicio) + 60, 23 * 60 + 59);
    e.inicio = inicio;
    e.fim = fim || emHora(padrao);
    if (!HORA.test(e.fim)) throw new PedidoInvalido("hora final inválida, use HH:MM");
    if (minutos(e.fim) <= minutos(e.inicio)) throw new PedidoInvalido("a hora final precisa vir depois da inicial, no mesmo dia");
  }
  const onde = limpo(local ?? "", 150, "local");
  if (onde) e.local = onde;
  if (lembrete_minutos !== undefined && lembrete_minutos !== null) {
    if (!Number.isInteger(lembrete_minutos) || lembrete_minutos < 0 || lembrete_minutos > 40320) throw new PedidoInvalido("lembrete entre 0 e 40320 minutos antes");
    e.lembrete_minutos = lembrete_minutos;
  }
  return e;
}

function antecedencia(m) {
  if (m === 0) return "na hora";
  const [n, um, varios] = m % 1440 === 0 ? [m / 1440, "dia", "dias"] : m % 60 === 0 ? [m / 60, "hora", "horas"] : [m, "minuto", "minutos"];
  return `${n} ${n === 1 ? um : varios} antes`;
}

export function fraseDoEvento(e) {
  const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", dateStyle: "full" }).format(new Date(`${e.data}T12:00:00Z`));
  const hora = e.inicio ? `das ${e.inicio} às ${e.fim}` : "o dia inteiro";
  const aviso = e.lembrete_minutos !== undefined ? `, com aviso no celular ${antecedencia(e.lembrete_minutos)}` : "";
  return `Vou marcar na agenda: ${e.titulo}, ${dia}, ${hora}${e.local ? `, em ${e.local}` : ""}${aviso}. Confirma?`;
}

// Nunca leva convidados: criar um evento não manda mensagem para ninguém.
export function corpoDoEvento(e) {
  const amanha = new Date(Date.parse(`${e.data}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return {
    id: e.id,
    summary: e.titulo,
    ...(e.local && { location: e.local }),
    ...(e.inicio
      ? { start: { dateTime: `${e.data}T${e.inicio}:00`, timeZone: FUSO }, end: { dateTime: `${e.data}T${e.fim}:00`, timeZone: FUSO } }
      : { start: { date: e.data }, end: { date: amanha } }),
    ...(e.lembrete_minutos !== undefined && { reminders: { useDefault: false, overrides: [{ method: "popup", minutes: e.lembrete_minutos }] } }),
  };
}
