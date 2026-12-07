# Publica o servidor da skill. Uso:  & .\infra\publicar.ps1 -SkillId amzn1.ask.skill.xxxx
# Antes: gravar a chave com definir-chave.ps1.
param([Parameter(Mandatory)][ValidatePattern('^amzn1\.ask\.skill\.[0-9a-f-]+$')][string]$SkillId, [string]$Projeto = "alexa-agente-dj", [int]$LimiteDia = 100, [switch]$BuscaGratis)

$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
$regiao = "us-central1"
$raiz = Split-Path $PSScriptRoot -Parent
$sa = "alexa-servidor@$Projeto.iam.gserviceaccount.com"   # le o segredo da chave e usa o Firestore

$saExiste = gcloud iam service-accounts list --project=$Projeto --filter="email=$sa" --format="value(email)"
if (-not $saExiste) {
  gcloud iam service-accounts create alexa-servidor --project=$Projeto
  if ($LASTEXITCODE -ne 0) { exit 1 }
  Start-Sleep -Seconds 15
}

# Na primeira publicacao ainda nao ha endereco: o "manter" fica desligado ate publicar de novo.
$url = gcloud functions list --v2 --regions=$regiao --project=$Projeto --filter="name~/alexa$" --format="value(serviceConfig.uri)"

# E-mail e agenda so entram se o acesso ja foi autorizado (autorizar-google.mjs)
$segredos = "ANTHROPIC_API_KEY=anthropic-api-key:latest"
$temGoogle = gcloud secrets list --project=$Projeto --filter="name~google-acesso$" --format="value(name)"
if ($temGoogle) { $segredos += ",GOOGLE_ACESSO=google-acesso:latest" }

# Busca gratis (Tavily) so com -BuscaGratis: em 25/11/2026 ela ficou mais lenta e errou mais que a da Claude
if ($BuscaGratis) { $temBusca = gcloud secrets list --project=$Projeto --filter="name~tavily-api-key$" --format="value(name)" }
if ($temBusca) { $segredos += ",TAVILY_API_KEY=tavily-api-key:latest" }

# WhatsApp so entra se a chave do app ja existe (criar-whats.mjs)
$temWhats = gcloud secrets list --project=$Projeto --filter="name~whats-chave$" --format="value(name)"
if ($temWhats) { $segredos += ",WHATS_CHAVE=whats-chave:latest" }

# TV so entra se a fila da ponte ja existe (criar-ponte-tv.ps1)
$tv = ""
$temPonte = gcloud pubsub subscriptions list --project=$Projeto --filter="name~tv-ponte$" --format="value(name)"
if ($temPonte) { $tv = ",TV=1" }

# Publico porque a Amazon chama sem login do Google; quem barra o resto e a assinatura + SKILL_ID.
# max-instances=1: as perguntas em andamento ficam na memoria. concurrency>1 (exige 1 CPU): o
# pedido /manter precisa cair na mesma instancia enquanto a Alexa recebe a resposta.
gcloud functions deploy alexa --gen2 --project=$Projeto --region=$regiao --runtime=nodejs22 --source="$raiz\servidor" --entry-point=alexa --trigger-http --allow-unauthenticated --service-account=$sa --set-env-vars="SKILL_ID=$SkillId,SERVICO_URL=$url,LIMITE_DIA=$LimiteDia,PROJETO=$Projeto$tv" --set-secrets="$segredos" --memory=512Mi --cpu=1 --concurrency=10 --timeout=60s --min-instances=0 --max-instances=1 --quiet --format=none
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "Endereco para o campo HTTPS da skill (certificado: opcao 'sub-domain ... wildcard certificate'):"
gcloud functions describe alexa --gen2 --project=$Projeto --region=$regiao --format="value(serviceConfig.uri)"
