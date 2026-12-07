# Guarda a chave da Anthropic no Secret Manager. Ela e digitada aqui e vai direto para o Google.
# Uso (PowerShell):  & D:\Projetos\Claude\alexa-agente\infra\definir-chave.ps1
param([string]$Projeto = "alexa-agente-dj")

$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
$seguro = Read-Host "Cole a chave da Anthropic e aperte Enter (ela nao aparece na tela)" -AsSecureString
$chave = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)).Trim()
if (-not $chave.StartsWith("sk-ant-")) { Write-Host "Isso nao parece uma chave da Anthropic (deveria comecar com sk-ant-). Nada foi alterado."; exit 1 }

gcloud services enable secretmanager.googleapis.com --project=$Projeto
if ($LASTEXITCODE -ne 0) { Write-Host "Nao consegui ativar o Secret Manager. Nada foi gravado."; exit 1 }

$existe = gcloud secrets list --project=$Projeto --filter="name~anthropic-api-key$" --format="value(name)"
if (-not $existe) {
  gcloud secrets create anthropic-api-key --project=$Projeto --replication-policy=automatic
  if ($LASTEXITCODE -ne 0) { Write-Host "Nao consegui criar o segredo. Espere um minuto e rode de novo."; exit 1 }
}

$arquivo = [IO.Path]::GetTempFileName()
try {
  [IO.File]::WriteAllText($arquivo, $chave)
  gcloud secrets versions add anthropic-api-key --data-file=$arquivo --project=$Projeto --format=none
  $ok = $LASTEXITCODE -eq 0
} finally { Remove-Item $arquivo -Force }
if (-not $ok) { Write-Host "Falhou ao gravar a chave."; exit 1 }

# So o servidor da skill pode ler
gcloud secrets add-iam-policy-binding anthropic-api-key --project=$Projeto --member="serviceAccount:alexa-servidor@$Projeto.iam.gserviceaccount.com" --role="roles/secretmanager.secretAccessor" --format=none
if ($LASTEXITCODE -eq 0) { Write-Host "Pronto: chave guardada no Secret Manager." }
