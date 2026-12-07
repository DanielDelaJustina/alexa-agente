// Autoriza o Gmail (leitura e envio) e a Agenda (leitura e criação de eventos) e guarda o acesso no Secret Manager.
// Primeira vez:  node D:\Projetos\Claude\alexa-agente\infra\autorizar-google.mjs "C:\caminho\client_secret_....json"
// Depois:        node D:\Projetos\Claude\alexa-agente\infra\autorizar-google.mjs   (reaproveita o cliente e o PIN guardados)
// O arquivo é o "cliente OAuth" do tipo App para computador, baixado do console do Google.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync, spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";

const PROJETO = "alexa-agente-dj";
const SEGREDO = "google-acesso";
const ESCOPOS = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/calendar.events"];

const sair = (m) => { console.error(`\n${m}`); process.exit(1); };

// Os argumentos são fixos (nada digitado vai para a linha de comando); segredos só pela entrada padrão.
function gcloud(args, { entrada, tolerar = false } = {}) {
  const r = spawnSync("gcloud", args, { input: entrada, encoding: "utf8", shell: true });
  if (r.status !== 0 && !tolerar) sair(`Falhou: gcloud ${args.slice(0, 3).join(" ")}\n${r.stderr}`);
  return { ok: r.status === 0, saida: (r.stdout ?? "").trim() };
}

const arquivo = process.argv[2];
let cliente, guardado;
if (arquivo) {
  try { cliente = JSON.parse(readFileSync(arquivo, "utf8")).installed; } catch (e) { sair(`Não consegui ler o arquivo: ${e.message}`); }
} else {
  const r = gcloud(["secrets", "versions", "access", "latest", `--secret=${SEGREDO}`, `--project=${PROJETO}`], { tolerar: true });
  if (!r.ok) sair('Na primeira vez, diga onde está o arquivo: node autorizar-google.mjs "C:\\...\\client_secret_xxx.json"');
  guardado = JSON.parse(r.saida);
  cliente = { client_id: guardado.client_id, client_secret: guardado.client_secret };
}
if (!cliente?.client_id || !cliente.client_secret) sair('O arquivo não é de um cliente do tipo "App para computador" (Desktop app).');
// O modo Pessoal pode criar o cliente num projeto próprio; as APIs precisam estar ativas nesse projeto.
const PROJETO_CLIENTE = cliente.project_id ?? PROJETO;
if (!guardado && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(PROJETO_CLIENTE)) sair("O arquivo tem um nome de projeto inválido.");

const leitor = createInterface({ input: process.stdin, output: process.stdout });
let pin = "";
for (;;) {
  pin = (await leitor.question(`Escolha um PIN de 4 a 8 números para abrir e-mail e agenda por voz (não use o do banco)${guardado?.pin ? ", ou só Enter para manter o atual" : ""}: `)).trim() || (guardado?.pin ?? "");
  if (/^\d{4,8}$/.test(pin)) break;
  console.log("Só números, de 4 a 8.");
}
leitor.close();

// Reaproveitando o cliente, as APIs já foram ativadas no projeto dele.
if (!guardado) console.log(`Ativando Gmail e Agenda no projeto ${PROJETO_CLIENTE}...`);
if (!guardado) gcloud(["services", "enable", "gmail.googleapis.com", "calendar-json.googleapis.com", `--project=${PROJETO_CLIENTE}`]);

const verificador = randomBytes(48).toString("base64url");
const estado = randomBytes(16).toString("base64url");
let avisarCodigo, avisarErro;
const espera = new Promise((ok, ruim) => { avisarCodigo = ok; avisarErro = ruim; });
const servidor = createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname !== "/") return res.writeHead(404).end();
  const certo = u.searchParams.get("state") === estado;
  res.writeHead(certo ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
  if (!certo) return res.end("Pedido inválido.");
  const codigo = u.searchParams.get("code");
  res.end(codigo ? "Pronto, pode fechar esta aba e voltar ao terminal." : "A autorização não foi concluída.");
  if (codigo) avisarCodigo(codigo); else avisarErro(new Error(u.searchParams.get("error") ?? "sem código"));
});
await new Promise((ok) => servidor.listen(0, "127.0.0.1", ok));
const retorno = `http://127.0.0.1:${servidor.address().port}/`;

const endereco = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: cliente.client_id, redirect_uri: retorno, response_type: "code", scope: ESCOPOS.join(" "),
  code_challenge: createHash("sha256").update(verificador).digest("base64url"), code_challenge_method: "S256",
  state: estado, access_type: "offline", prompt: "consent",
})}`;
console.log("\nAbrindo o navegador. Se não abrir, copie este endereço:\n\n" + endereco + "\n");
spawn("rundll32", ["url.dll,FileProtocolHandler", endereco], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();

const prazo = setTimeout(() => avisarErro(new Error("passaram 5 minutos sem autorização")), 5 * 60_000);
let codigo;
try { codigo = await espera; } catch (e) { sair(`Não autorizado: ${e.message}`); }
clearTimeout(prazo);
servidor.close();

const r = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  body: new URLSearchParams({ client_id: cliente.client_id, client_secret: cliente.client_secret, code: codigo, code_verifier: verificador, grant_type: "authorization_code", redirect_uri: retorno }),
});
const tokens = await r.json();
if (!r.ok) sair(`O Google recusou a troca: ${tokens.error} ${tokens.error_description ?? ""}`);
if (!tokens.refresh_token) sair("O Google não devolveu a autorização permanente. Rode de novo.");
const faltam = ESCOPOS.filter((e) => !tokens.scope?.split(" ").includes(e));
if (faltam.length) sair(`Faltou marcar na tela do Google: ${faltam.join(", ")}. Rode de novo e marque todas as caixas.`);

console.log("Conferindo o acesso...");
const perfil = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${tokens.access_token}` } });
if (!perfil.ok) sair(`Não consegui ver qual conta foi autorizada (erro ${perfil.status}). Espere uns minutos e rode de novo. Nada foi guardado.`);
const confirmacao = createInterface({ input: process.stdin, output: process.stdout });
const resposta = await confirmacao.question(`\nConta autorizada: ${(await perfil.json()).emailAddress}\nÉ essa mesma? (s/n) `);
confirmacao.close();
if (!/^s(im)?$/i.test(resposta.trim())) sair("Nada foi guardado. Rode de novo e escolha a outra conta na tela do Google.");
for (const [nome, u] of [["Gmail", "https://gmail.googleapis.com/gmail/v1/users/me/profile"], ["Agenda", "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1"]]) {
  const t = await fetch(u, { headers: { authorization: `Bearer ${tokens.access_token}` } });
  console.log(`  ${nome}: ${t.ok ? "ok" : `erro ${t.status} (se acabou de ativar, espere uns minutos)`}`);
}

console.log("Guardando no Secret Manager...");
if (!gcloud(["secrets", "describe", SEGREDO, `--project=${PROJETO}`], { tolerar: true }).ok) gcloud(["secrets", "create", SEGREDO, `--project=${PROJETO}`, "--replication-policy=automatic"]);
const { client_id, client_secret } = cliente;
gcloud(["secrets", "versions", "add", SEGREDO, "--data-file=-", `--project=${PROJETO}`], { entrada: JSON.stringify({ client_id, client_secret, refresh_token: tokens.refresh_token, pin, escrita: true, envio: true }) });
gcloud(["secrets", "add-iam-policy-binding", SEGREDO, `--project=${PROJETO}`, `--member=serviceAccount:alexa-servidor@${PROJETO}.iam.gserviceaccount.com`, "--role=roles/secretmanager.secretAccessor", "--format=none"]);
console.log(`\nPronto: acesso guardado.${arquivo ? ` Agora pode apagar o arquivo ${arquivo}` : ""}`);
process.exit(0);
