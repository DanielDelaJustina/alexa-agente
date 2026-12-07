# Simula o aviso de orcamento (nao desliga nada) e mostra o log do disjuntor.
param([string]$Projeto = "alexa-agente-dj")
# Aspas escapadas: o PowerShell 5.1 as remove ao chamar programas externos
gcloud pubsub topics publish orcamento-alerta --project=$Projeto --message='{\"teste\":true,\"costAmount\":1,\"budgetAmount\":10,\"currencyCode\":\"BRL\"}'
Start-Sleep -Seconds 25
gcloud functions logs read disjuntor-gastos --gen2 --project=$Projeto --region=us-central1 --limit=10
