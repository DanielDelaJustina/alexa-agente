// Compara a busca grátis (Tavily) com a paga (Claude) nas mesmas perguntas, usando o próprio agente, sem memória nem e-mail.
// Uso:  node D:\Projetos\Claude\alexa-agente\infra\comparar-buscas.mjs
// Com --so-tavily não roda a paga.
// As chaves vêm do Secret Manager e não aparecem na tela. Custa cerca de US$ 0,11 e 12 créditos do Tavily.
import { spawnSync } from "node:child_process";

const segredo = (nome) => {
  const r = spawnSync("gcloud", ["secrets", "versions", "access", "latest", `--secret=${nome}`, "--project=alexa-agente-dj"], { encoding: "utf8", shell: true });
  if (r.status !== 0) { console.error(`Não consegui ler ${nome}.`); process.exit(1); }
  return r.stdout.trim();
};
process.env.ANTHROPIC_API_KEY = segredo("anthropic-api-key");
const { perguntar } = await import("../servidor/agente.js");
const { Busca } = await import("../servidor/busca.js");
const busca = new Busca(segredo("tavily-api-key"));

const PERGUNTAS = [
  "quanto está o dólar hoje", "quem ganhou o último jogo do Flamengo", "quais as principais notícias do Brasil hoje",
  "qual o preço do iPhone mais novo no Brasil", "quem é o prefeito de Curitiba no Paraná", "quando é o próximo feriado nacional",
  "quando sai o próximo jogo do Flamengo", "que horas abre a Copel amanhã", "quem ganhou a eleição para presidente do Brasil", "quanto está o preço da soja hoje no Paraná",
];
const total = { Claude: 0, Tavily: 0 };
for (const p of PERGUNTAS) {
  console.log(`\n# ${p}`);
  for (const [nome, opcoes] of [["Claude", {}], ["Tavily", { busca }]].slice(process.argv.includes("--so-tavily") ? 1 : 0)) {
    const inicio = Date.now();
    try {
      const r = await perguntar([{ role: "user", content: p }], opcoes);
      const ms = Date.now() - inicio;
      total[nome] += ms;
      console.log(`${nome} (${(ms / 1000).toFixed(1)} s, pagas ${r.buscas}, grátis ${r.gratis}): ${r.texto}`);
    } catch (e) { console.log(`${nome}: erro ${e.status ?? ""} ${e.name}`); }
  }
}
console.log(`\nMédia: Claude ${(total.Claude / PERGUNTAS.length / 1000).toFixed(1)} s, Tavily ${(total.Tavily / PERGUNTAS.length / 1000).toFixed(1)} s`);
