// PIN falado para o que é pessoal (e-mail e agenda). É conferido aqui e nunca chega ao modelo nem ao log.
import { timingSafeEqual, createHash } from "node:crypto";

const DIGITOS = { zero: 0, um: 1, uma: 1, dois: 2, duas: 2, três: 3, tres: 3, quatro: 4, cinco: 5, seis: 6, meia: 6, sete: 7, oito: 8, nove: 9 };
const MAX_ERROS_DIA = 10;

// "um dois três quatro", "1 2 3 4", "1234" ou "é 1234" viram "1234". Sem dígito algum devolve null.
export function digitosDaFala(frase) {
  let s = "";
  for (const p of frase.toLowerCase().split(/[\s,.-]+/)) {
    if (/^\d+$/.test(p)) s += p;
    else if (Object.hasOwn(DIGITOS, p)) s += DIGITOS[p];
  }
  return s || null;
}

const resumo = (t) => createHash("sha256").update(t).digest();
let erros = { dia: "", n: 0 };

function doDia() {
  const dia = new Date().toISOString().slice(0, 10);
  if (erros.dia !== dia) erros = { dia, n: 0 };
  return erros;
}

export const pinBloqueado = () => doDia().n >= MAX_ERROS_DIA;

export function conferirPin(dito, certo) {
  if (pinBloqueado()) return false;
  const ok = timingSafeEqual(resumo(dito), resumo(certo));
  if (!ok) doDia().n++;
  return ok;
}

export const zerarErrosParaTeste = () => { erros = { dia: "", n: 0 }; };
