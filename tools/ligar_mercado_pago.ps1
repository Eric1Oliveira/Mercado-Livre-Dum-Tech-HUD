# Liga a mensalidade automatica pelo Mercado Pago, na ordem certa, de uma vez.
#   powershell -ExecutionPolicy Bypass -File tools\ligar_mercado_pago.ps1
#
# O que ele faz (para no primeiro erro):
#   1. pede as credenciais do Mercado Pago (o Access Token e a assinatura secreta
#      nao aparecem na tela) e gera o segredo da rotina diaria;
#   2. grava a Public Key no site (landingpage/js/config.js - ela e publica);
#   3. aplica a migration do banco (db push);
#   4. guarda os segredos nas Edge Functions (secrets set);
#   5. publica a funcao mensalidade;
#   6. grava os precos e os planos prontos (supabase/seeds/precos_2026_11.sql);
#   7. agenda a rotina diaria (supabase/agendar_rotina.sql, com o segredo);
#   8. publica o site e o painel (o instalador publico continua o 1.12.0).
#
# A cobranca automatica fica DESLIGADA: depois de testar no modo teste, voce
# liga no painel (Planos > Planos e precos > Ligar cobranca automatica).
#
# Para testar: use as credenciais de PRODUCAO da CONTA DE TESTE VENDEDOR
# (APP_USR-..., criadas logado nela) - e o que o Mercado Pago pede para
# assinaturas. Para ir de verdade, rode de novo com as credenciais de producao
# da SUA conta (tambem APP_USR-...): ele so troca o que precisa.
param(
  [switch]$SemSite   # nao publica o site/painel no fim
)
$ErrorActionPreference = "Stop"
$raiz = Split-Path -Parent $PSScriptRoot
Set-Location $raiz

function Ler-Segredo([string]$pergunta) {
  $seguro = Read-Host $pergunta -AsSecureString
  $ponteiro = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ponteiro).Trim() }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ponteiro) }
}

function Gravar-SemBom([string]$caminho, [string]$texto) {
  [IO.File]::WriteAllText($caminho, $texto, (New-Object Text.UTF8Encoding $false))
}

function Passo([string]$titulo, [scriptblock]$acao) {
  Write-Host ""
  Write-Host "==> $titulo" -ForegroundColor Cyan
  $global:LASTEXITCODE = 0
  & $acao
  if ($LASTEXITCODE -ne 0) { throw "Parou em: $titulo (codigo $LASTEXITCODE)" }
}

# ------------------------------------------------------------ credenciais --
Write-Host "Mercado Pago > Suas integracoes > (sua aplicacao) > Credenciais" -ForegroundColor Yellow
$publica = (Read-Host "Public Key (TEST-... ou APP_USR-...)").Trim()
if ($publica -notmatch '^(TEST|APP_USR)-[0-9a-fA-F-]{20,}$') { throw "A Public Key nao parece certa: comeca com TEST- ou APP_USR-." }
$token = Ler-Segredo "Access Token (TEST-... ou APP_USR-..., nao aparece na tela)"
if ($token -notmatch '^(TEST|APP_USR)-[0-9A-Za-z-]{20,}$') { throw "O Access Token nao parece certo." }
if (($publica.StartsWith("TEST-")) -ne ($token.StartsWith("TEST-"))) {
  throw "A Public Key e o Access Token precisam ser os dois de teste ou os dois de producao."
}
Write-Host "Mercado Pago > Suas integracoes > Webhooks > Assinatura secreta" -ForegroundColor Yellow
$webhook = Ler-Segredo "Assinatura secreta dos Webhooks (nao aparece na tela)"
if ($webhook.Length -lt 16) { throw "A assinatura secreta parece curta demais." }

$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$rotina = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')

# ------------------------------------------------------------------ passos --
Passo "Public Key no site" {
  $config = Join-Path $raiz "landingpage\js\config.js"
  $texto = [IO.File]::ReadAllText($config)
  $novo = [regex]::Replace($texto, 'MP_PUBLIC_KEY: "[^"]*"', "MP_PUBLIC_KEY: `"$publica`"")
  if ($novo -eq $texto -and $texto -notmatch [regex]::Escape($publica)) { throw "Nao achei MP_PUBLIC_KEY em config.js" }
  Gravar-SemBom $config $novo
}

Passo "Banco: migration do Mercado Pago" { npx supabase db push --linked --yes }

Passo "Segredos das Edge Functions" {
  npx supabase secrets set "MP_ACCESS_TOKEN=$token" "MP_WEBHOOK_SECRET=$webhook" "DUMTECH_ROTINA_SEGREDO=$rotina"
}

Passo "Publicar a funcao mensalidade" { npx supabase functions deploy mensalidade --no-verify-jwt --use-api }

Passo "Precos e planos prontos" { npx supabase db query --linked -f supabase\seeds\precos_2026_11.sql }

Passo "Agendar a rotina diaria (08:00)" {
  $temporario = Join-Path $env:TEMP "dumtech_agendar_rotina.sql"
  try {
    $sql = [IO.File]::ReadAllText((Join-Path $raiz "supabase\agendar_rotina.sql")).Replace("COLE_O_SEGREDO_AQUI", $rotina)
    Gravar-SemBom $temporario $sql
    npx supabase db query --linked -f $temporario
  } finally {
    Remove-Item $temporario -Force -ErrorAction SilentlyContinue
  }
}

if (-not $SemSite) {
  Passo "Publicar o site e o painel (instalador publico continua o 1.12.0)" {
    & (Join-Path $raiz "tools\publicar_site.ps1") -Generico (Join-Path $raiz "build\versoes\DumTech-Hub-Setup-1.12.0.exe")
  }
}

Write-Host ""
Write-Host "Pronto." -ForegroundColor Green
Write-Host "Confira no Mercado Pago > Webhooks (da MESMA aplicacao destas credenciais) que a URL e:"
Write-Host "  https://kpiyhhmtteojqxhhmcyr.supabase.co/functions/v1/mensalidade/mp"
Write-Host "  eventos: 'Planos e assinaturas' e 'Vinculacao de assinatura'"
Write-Host "Depois: painel > Planos > Planos e precos. O cartao Mercado Pago mostra a conta conectada"
Write-Host "e avisa se ela e de teste (TESTUSER...)."
Write-Host "Teste: ligue a cobranca automatica e assine no site com o E-MAIL DA CONTA TESTE COMPRADORA"
Write-Host "e um cartao de teste. Deu certo? Rode de novo com as credenciais da sua conta de verdade."
