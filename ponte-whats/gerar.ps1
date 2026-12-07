# Gera o app (ponte-whats.apk) com a chave e o endereço do servidor. Antes: infra/criar-whats.mjs.
# Uso:  & D:\Projetos\Claude\alexa-agente\ponte-whats\gerar.ps1
$ErrorActionPreference = "Stop"
$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
$pasta = Join-Path $env:USERPROFILE ".ponte-whats"
$aqui = $PSScriptRoot
foreach ($f in "chave.txt","google-services.json") { if (-not (Test-Path (Join-Path $pasta $f))) { Write-Host "Falta $f em $pasta. Rode infra/criar-whats.mjs."; exit 1 } }
$url = gcloud functions describe alexa --gen2 --project=alexa-agente-dj --region=us-central1 --format="value(serviceConfig.uri)"
[IO.File]::WriteAllText((Join-Path $pasta "servidor.txt"), $url)
Copy-Item (Join-Path $pasta "google-services.json") (Join-Path $aqui "app\google-services.json") -Force
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
$env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA "Android\Sdk"
Push-Location $aqui
try { & .\gradlew.bat assembleRelease --quiet; if ($LASTEXITCODE -ne 0) { exit 1 } } finally { Pop-Location }
Copy-Item (Join-Path $aqui "app\build\outputs\apk\release\app-release.apk") (Join-Path $aqui "ponte-whats.apk") -Force
Write-Host "Pronto: $aqui\ponte-whats.apk"
