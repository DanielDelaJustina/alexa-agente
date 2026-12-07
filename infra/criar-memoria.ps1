# Ativa o Firestore (memoria entre conversas) e deixa so o servidor da skill acessar. Rodar uma vez.
# Custo esperado: zero (cota gratis de 1 GB, 50 mil leituras e 20 mil gravacoes por dia).
param([string]$Projeto = "alexa-agente-dj")

$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")

gcloud services enable firestore.googleapis.com --project=$Projeto
if ($LASTEXITCODE -ne 0) { exit 1 }

$banco = gcloud firestore databases list --project=$Projeto --format="value(name)"
if (-not $banco) {
  gcloud firestore databases create --project=$Projeto --location=us-central1 --type=firestore-native --edition=standard --format=none
  if ($LASTEXITCODE -ne 0) { Write-Host "Falhou ao criar o banco. Espere um minuto e rode de novo."; exit 1 }
}

gcloud projects add-iam-policy-binding $Projeto --member="serviceAccount:alexa-servidor@$Projeto.iam.gserviceaccount.com" --role="roles/datastore.user" --condition=None --format=none
if ($LASTEXITCODE -ne 0) { exit 1 }
gcloud firestore databases list --project=$Projeto --format="table(name,locationId,type,freeTier)"
