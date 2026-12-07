# Cria a fila entre o agente e a ponte da TV e grava a chave da ponte neste computador. Rodar uma vez.
# Custo esperado: zero (Pub/Sub tem 10 GB gratis por mes; isto usa bem menos de 1 GB).
# A chave so consegue ler esta fila: nao publica, nao le e-mail, memoria nem outra coisa do projeto.
# Depois: publicar.ps1. Para desfazer: apagar a assinatura tv-ponte, o topico tv-comandos e a conta ponte-tv.
param([string]$Projeto = "alexa-agente-dj")

$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
$pasta = Join-Path $env:USERPROFILE ".ponte-tv"
$arquivo = Join-Path $pasta "chave-fila.json"
$conta = "ponte-tv@$Projeto.iam.gserviceaccount.com"

function Invoke-Passo([string]$Nome, [scriptblock]$Comando) {
  Write-Host "== $Nome"
  & $Comando
  if ($LASTEXITCODE -ne 0) { Write-Host "PAROU em: $Nome (se o projeto acabou de mudar, espere um minuto e rode de novo)"; exit 1 }
}

if (-not (gcloud pubsub topics list --project=$Projeto --filter="name~/tv-comandos$" --format="value(name)")) {
  Invoke-Passo "Topico" { gcloud pubsub topics create tv-comandos --project=$Projeto }
}
if (-not (gcloud pubsub subscriptions list --project=$Projeto --filter="name~/tv-ponte$" --format="value(name)")) {
  Invoke-Passo "Assinatura" { gcloud pubsub subscriptions create tv-ponte --topic=tv-comandos --project=$Projeto --ack-deadline=10 --message-retention-duration=10m --expiration-period=never }
}
if (-not (gcloud iam service-accounts list --project=$Projeto --filter="email=$conta" --format="value(email)")) {
  Invoke-Passo "Conta da ponte" { gcloud iam service-accounts create ponte-tv --project=$Projeto }
  Start-Sleep -Seconds 15
}
Invoke-Passo "Servidor publica" { gcloud pubsub topics add-iam-policy-binding tv-comandos --project=$Projeto --member="serviceAccount:alexa-servidor@$Projeto.iam.gserviceaccount.com" --role="roles/pubsub.publisher" --format=none }
Invoke-Passo "Ponte le a fila" { gcloud pubsub subscriptions add-iam-policy-binding tv-ponte --project=$Projeto --member="serviceAccount:$conta" --role="roles/pubsub.subscriber" --format=none }

New-Item -ItemType Directory -Force $pasta | Out-Null
if (-not (Test-Path $arquivo)) {
  Invoke-Passo "Chave da ponte" { gcloud iam service-accounts keys create $arquivo --iam-account=$conta --project=$Projeto }
}
$url = gcloud functions describe alexa --gen2 --project=$Projeto --region=us-central1 --format="value(serviceConfig.uri)"
if (-not $url) { Write-Host "Nao achei o endereco do servidor."; exit 1 }
[IO.File]::WriteAllText((Join-Path $pasta "servidor.json"), (@{ url = $url } | ConvertTo-Json -Compress))
Write-Host "Pronto. Falta publicar o servidor e deixar a ponte ligada (node ponte.js)."
