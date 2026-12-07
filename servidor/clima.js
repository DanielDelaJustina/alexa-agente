// Previsão do tempo pelo Open-Meteo: grátis para uso pessoal, sem chave (dados CC BY 4.0, Open-Meteo.com).
// Só o nome da cidade e as coordenadas dela saem daqui.
import { PedidoInvalido } from "./memoria.js";

const CODIGOS = {
  0: "céu limpo", 1: "quase sem nuvens", 2: "parcialmente nublado", 3: "nublado", 45: "neblina", 48: "neblina com geada",
  51: "garoa fraca", 53: "garoa", 55: "garoa forte", 56: "garoa congelante", 57: "garoa congelante forte",
  61: "chuva fraca", 63: "chuva", 65: "chuva forte", 66: "chuva congelante", 67: "chuva congelante forte",
  71: "neve fraca", 73: "neve", 75: "neve forte", 77: "grãos de neve",
  80: "pancadas de chuva fracas", 81: "pancadas de chuva", 82: "pancadas de chuva fortes", 85: "pancadas de neve", 86: "pancadas de neve fortes",
  95: "trovoadas", 96: "trovoadas com granizo", 97: "trovoadas fortes", 99: "trovoadas com granizo forte",
};
const pais = new Intl.DisplayNames("pt-BR", { type: "region" });
const nomeDoPais = (c) => { try { return pais.of(c); } catch { return ""; } };
const ceu = (c) => CODIGOS[c] ?? "condição desconhecida";
const simples = (t) => String(t ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const num = (n) => (typeof n === "number" ? Math.round(n) : null);

const guardado = new Map();
async function comCache(chave, minutos, buscar) {
  const g = guardado.get(chave);
  if (g && Date.now() < g.vence) return g.valor;
  const valor = await buscar();
  if (guardado.size >= 200) guardado.clear();
  guardado.set(chave, { valor, vence: Date.now() + minutos * 60_000 });
  return valor;
}
export const limparCache = () => guardado.clear();

async function pedir(url, parametros) {
  const r = await fetch(`${url}?${new URLSearchParams(parametros)}`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`Open-Meteo: ${r.status}`);
  return r.json();
}

const nomeDoLugar = (l) => [l.name, l.admin1, l.country].filter(Boolean).join(", ").slice(0, 120);

async function acharLugar(cidade, regiao) {
  const lugares = await comCache(`l:${simples(cidade)}`, 24 * 60, async () =>
    (await pedir("https://geocoding-api.open-meteo.com/v1/search", { name: cidade, count: "20", language: "pt" })).results ?? []);
  if (!lugares.length) throw new PedidoInvalido(`não achei a cidade ${cidade}`);
  // O nome exato vence o começo de nome ("Toledo" não é "Toledo Bend").
  // Nome bem diferente do pedido é tradução ("New York" volta como "Nova Iorque") e também vale como exato.
  const exatos = lugares.filter((l) => simples(l.name) === simples(cidade) || !simples(l.name).startsWith(simples(cidade)));
  const candidatos = exatos.length ? exatos : lugares;
  if (!regiao) return candidatos[0];
  const r = simples(regiao);
  const noEstado = (l) => simples(l.admin1) === r;
  const noPais = (l) => [l.country, l.country_code, nomeDoPais(l.country_code)].some((n) => simples(n) === r);
  const certo = candidatos.find(noEstado) ?? candidatos.find(noPais) ?? lugares.find(noEstado) ?? lugares.find(noPais);
  if (certo) return certo;
  throw new PedidoInvalido(`não achei ${cidade} em ${regiao}; existem: ${candidatos.slice(0, 5).map(nomeDoLugar).join("; ")}. Se for fora do Brasil, tente o nome local ou em inglês`);
}

const PERIODOS = [["madrugada", 0, 6], ["manhã", 6, 12], ["tarde", 12, 18], ["noite", 18, 24]];

// Resume as horas em períodos; o que já passou hoje fica de fora.
function porPeriodo(horas, data, agora) {
  const saida = {};
  for (const [nome, de, ate] of PERIODOS) {
    const ids = [];
    for (let i = 0; i < horas.time.length; i++) {
      const h = Number(horas.time[i].slice(11, 13));
      if (horas.time[i].startsWith(data) && h >= de && h < ate && horas.time[i].slice(0, 13) >= agora.slice(0, 13)) ids.push(i);
    }
    if (!ids.length) continue;
    const temps = ids.map((i) => horas.temperature_2m[i]).filter((t) => typeof t === "number");
    const chances = ids.map((i) => horas.precipitation_probability[i]).filter((t) => typeof t === "number");
    saida[nome] = {
      ...(temps.length && { temperatura: `${num(Math.min(...temps))} a ${num(Math.max(...temps))} graus` }),
      ...(chances.length && { chance_de_chuva: `${Math.max(...chances)}%` }),
      ceu: ceu(Math.max(...ids.map((i) => horas.weather_code[i] ?? 0))),
    };
  }
  return saida;
}

export async function clima({ cidade, regiao = "", dias = 3 }) {
  if (typeof cidade !== "string" || cidade.trim().length < 2 || cidade.length > 80) throw new PedidoInvalido("cidade inválida");
  if (typeof regiao !== "string" || regiao.length > 80) throw new PedidoInvalido("região inválida");
  const total = Math.min(Math.max(Math.trunc(dias) || 3, 1), 16);
  const lugar = await acharLugar(cidade.trim(), regiao.trim());
  // Sempre 16 dias, para a mesma resposta servir a outras perguntas sobre a cidade.
  const p = await comCache(`p:${lugar.id}`, 10, () => pedir("https://api.open-meteo.com/v1/forecast", {
    latitude: lugar.latitude, longitude: lugar.longitude, timezone: "auto", forecast_days: "16",
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max,sunrise,sunset,uv_index_max",
    hourly: "temperature_2m,precipitation_probability,weather_code",
  }));
  const { current: a, daily: d, hourly: h } = p;
  return {
    lugar: nomeDoLugar(lugar),
    agora: {
      hora_local: a.time.slice(11, 16), temperatura: num(a.temperature_2m), sensacao: num(a.apparent_temperature),
      umidade: `${num(a.relative_humidity_2m)}%`, ceu: ceu(a.weather_code), vento_kmh: num(a.wind_speed_10m),
    },
    dias: d.time.slice(0, total).map((data, i) => ({
      data,
      dia: new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long" }).format(new Date(`${data}T12:00:00Z`)),
      minima: num(d.temperature_2m_min[i]), maxima: num(d.temperature_2m_max[i]), ceu: ceu(d.weather_code[i]),
      chuva_mm: num(d.precipitation_sum[i]), chance_de_chuva: `${d.precipitation_probability_max[i] ?? "?"}%`,
      rajada_kmh: num(d.wind_gusts_10m_max[i]), uv: num(d.uv_index_max[i]),
      nascer_do_sol: d.sunrise[i]?.slice(11, 16), por_do_sol: d.sunset[i]?.slice(11, 16),
      ...(i < 3 && { periodos: porPeriodo(h, data, a.time) }),
    })),
  };
}
