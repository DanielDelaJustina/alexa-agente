# Cria o projeto no GCP com o disjuntor de R$ 10 ANTES de qualquer outra coisa. Rodar uma vez.
# Custo esperado: zero (cota gratuita). Pode ser rodado de novo se parar no meio.
# Uso: & .\infra\criar-projeto.ps1 -Faturamento XXXXXX-XXXXXX-XXXXXX   (ID da conta de faturamento: gcloud billing accounts list)
param([string]$Projeto = "alexa-agente-dj", [Parameter(Mandatory)][ValidatePattern("^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$")][string]$Faturamento)

$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
$regiao = "us-central1"
$raiz = Split-Path $PSScriptRoot -Parent

function Invoke-Passo([string]$Nome, [scriptblock]$Comando) {
  Write-Host "== $Nome"
  & $Comando
  if ($LASTEXITCODE -ne 0) { Write-Host "PAROU em: $Nome"; exit 1 }
}

$existe = gcloud projects list --filter="projectId=$Projeto" --format="value(projectId)"
if (-not $existe) { Invoke-Passo "Criar projeto" { gcloud projects create $Projeto --name="alexa-agente" } }
$numero = gcloud projects describe $Projeto --format="value(projectNumber)"

Invoke-Passo "Ligar faturamento" { gcloud billing projects link $Projeto --billing-account=$Faturamento --format=none }
Invoke-Passo "Ativar APIs" { gcloud services enable billingbudgets.googleapis.com cloudbilling.googleapis.com pubsub.googleapis.com cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com eventarc.googleapis.com cloudresourcemanager.googleapis.com --project=$Projeto }

# Orcamento -> topico -> function que desliga o faturamento
$topico = gcloud pubsub topics list --project=$Projeto --filter="name:orcamento-alerta" --format="value(name)"
if (-not $topico) { Invoke-Passo "Topico" { gcloud pubsub topics create orcamento-alerta --project=$Projeto } }
$orcamento = gcloud billing budgets list --billing-account=$Faturamento --billing-project=$Projeto --filter="displayName=$Projeto" --format="value(name)"
if (-not $orcamento) {
  Invoke-Passo "Orcamento R$ 10" { gcloud billing budgets create --billing-account=$Faturamento --billing-project=$Projeto --display-name=$Projeto --budget-amount="10BRL" --filter-projects="projects/$Projeto" --threshold-rule="percent=0.5" --threshold-rule="percent=1.0" --notifications-rule-pubsub-topic="projects/$Projeto/topics/orcamento-alerta" }
}

$sa = "disjuntor@$Projeto.iam.gserviceaccount.com"
$saExiste = gcloud iam service-accounts list --project=$Projeto --filter="email=$sa" --format="value(email)"
if (-not $saExiste) { Invoke-Passo "Conta do disjuntor" { gcloud iam service-accounts create disjuntor --project=$Projeto }; Start-Sleep -Seconds 15 }
foreach ($papel in "roles/billing.projectManager","roles/browser","roles/eventarc.eventReceiver") {
  Invoke-Passo "Papel $papel" { gcloud projects add-iam-policy-binding $Projeto --member="serviceAccount:$sa" --role=$papel --condition=None --format=none }
}
Invoke-Passo "Permissao de build" { gcloud projects add-iam-policy-binding $Projeto --member="serviceAccount:$numero-compute@developer.gserviceaccount.com" --role="roles/cloudbuild.builds.builder" --condition=None --format=none }

Invoke-Passo "Publicar disjuntor" { gcloud functions deploy disjuntor-gastos --gen2 --project=$Projeto --region=$regiao --runtime=python312 --source="$raiz\infra\disjuntor" --entry-point=disjuntor --trigger-topic=orcamento-alerta --service-account=$sa --trigger-service-account=$sa --set-env-vars="GCP_PROJECT_ID=$Projeto" --memory=256Mi --max-instances=1 --quiet --format=none }
Invoke-Passo "Permissao de chamada" { gcloud run services add-iam-policy-binding disjuntor-gastos --project=$Projeto --region=$regiao --member="serviceAccount:$sa" --role="roles/run.invoker" --format=none }

Write-Host "Projeto pronto. Teste o disjuntor com:  & .\infra\testar-disjuntor.ps1"
