// Prepara o WhatsApp pela Alexa: Firebase no projeto (para o servidor acordar o celular), o app Android
// registrado, a chave que o app usa para falar com o servidor e a permissão do servidor de mandar avisos.
// Uso: node D:\Projetos\Claude\alexa-agente\infra\criar-whats.mjs   (pode rodar de novo; o que existe é mantido)
// Custo esperado: zero (Firebase Cloud Messaging é gratuito).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PROJETO = "alexa-agente-dj";
const PACOTE = "br.casa.ponte.whats";
const PASTA = join(homedir(), ".ponte-whats"); // fora do projeto
const SA = `alexa-servidor@${PROJETO}.iam.gserviceaccount.com`;

const gcloud = (args, { entrada, tolerar = false } = {}) => {
  const r = spawnSync("gcloud", args, { input: entrada, encoding: "utf8", shell: true });
  if (r.status !== 0 && !tolerar) { console.error(`Falhou: gcloud ${args.slice(0, 3).join(" ")}\n${r.stderr}`); process.exit(1); }
  return { ok: r.status === 0, saida: (r.stdout ?? "").trim() };
};
const token = gcloud(["auth", "print-access-token"]).saida;
const api = async (metodo, url, corpo) => {
  const r = await fetch(`https://firebase.googleapis.com/v1beta1/${url}`, { method: metodo, headers: { authorization: `Bearer ${token}`, "x-goog-user-project": PROJETO, "content-type": "application/json" }, body: corpo && JSON.stringify(corpo) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j };
};
const esperar = async (op) => {
  for (let i = 0; i < 30 && !op.done; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    op = (await api("GET", op.name)).j;
  }
  if (op.error) { console.error("Falhou:", op.error.message); process.exit(1); }
  return op.response;
};

console.log("== APIs");
gcloud(["services", "enable", "firebase.googleapis.com", "fcm.googleapis.com", `--project=${PROJETO}`]);

console.log("== Firebase no projeto");
if ((await api("GET", `projects/${PROJETO}`)).status !== 200) {
  const r = await api("POST", `projects/${PROJETO}:addFirebase`, {});
  if (r.status >= 300) { console.error("Não consegui ligar o Firebase:", r.j.error?.message); process.exit(1); }
  await esperar(r.j);
}

console.log("== App Android");
let app = (await api("GET", `projects/${PROJETO}/androidApps`)).j.apps?.find((a) => a.packageName === PACOTE);
if (!app) {
  const r = await api("POST", `projects/${PROJETO}/androidApps`, { packageName: PACOTE, displayName: "Ponte WhatsApp" });
  if (r.status >= 300) { console.error("Não consegui registrar o app:", r.j.error?.message); process.exit(1); }
  app = await esperar(r.j);
}
const config = (await api("GET", `projects/${PROJETO}/androidApps/${app.appId}/config`)).j;
mkdirSync(PASTA, { recursive: true });
writeFileSync(join(PASTA, "google-services.json"), Buffer.from(config.configFileContents, "base64"));

console.log("== Servidor pode acordar o celular");
gcloud(["projects", "add-iam-policy-binding", PROJETO, `--member=serviceAccount:${SA}`, "--role=roles/firebasecloudmessaging.admin", "--condition=None", "--format=none"]);

console.log("== Chave entre o app e o servidor");
const arquivoChave = join(PASTA, "chave.txt");
if (!gcloud(["secrets", "describe", "whats-chave", `--project=${PROJETO}`], { tolerar: true }).ok) {
  const chave = randomBytes(32).toString("base64url");
  gcloud(["secrets", "create", "whats-chave", `--project=${PROJETO}`, "--replication-policy=automatic", "--format=none"]);
  gcloud(["secrets", "versions", "add", "whats-chave", "--data-file=-", `--project=${PROJETO}`, "--format=none"], { entrada: chave });
  writeFileSync(arquivoChave, chave);
} else if (!existsSync(arquivoChave)) {
  writeFileSync(arquivoChave, gcloud(["secrets", "versions", "access", "latest", "--secret=whats-chave", `--project=${PROJETO}`]).saida);
}
gcloud(["secrets", "add-iam-policy-binding", "whats-chave", `--project=${PROJETO}`, `--member=serviceAccount:${SA}`, "--role=roles/secretmanager.secretAccessor", "--format=none"]);
console.log(`Pronto. Arquivos do app em ${PASTA}.`);
