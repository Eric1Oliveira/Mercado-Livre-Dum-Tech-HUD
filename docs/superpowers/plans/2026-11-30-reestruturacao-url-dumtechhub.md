# Reestruturação de URL — `/` → `/dumtechhub/` Implementation Plan

> **Correção aplicada em 30/11/2026 (revisão pós-publicação).** As Tarefas 4 e 5 abaixo
> copiavam o MESMO `.htaccess` para a raiz e para `/dumtechhub/`. Dentro de `/dumtechhub/`
> a regra `pedido/ → /dumtechhub/pedido/` casava com o próprio destino: loop infinito em
> baixar, guia, pedido, agendar e passo a passo. Como ficou:
> - `raiz-do-site/.htaccess` → raiz do domínio: www, https e os redirects dos endereços antigos.
> - `raiz-do-site/painel/.htaccess` → o `/painel/` antigo (a pasta tem `.htaccess` próprio no servidor).
> - `landingpage/.htaccess` → só `/dumtechhub/` (`RewriteBase /dumtechhub/`), sem redirects antigos.
> - O CORS das Edge Functions compara só a ORIGEM do `DUMTECH_SITE_URL` (`soOrigem`): com
>   `/dumtechhub` no segredo, a comparação do texto inteiro recusaria o pagamento.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mover todos os caminhos do Hub de `dumtechsolution.com/` para `dumtechsolution.com/dumtechhub/`, de forma totalmente assintomática para clientes em qualquer versão instalada, liberando a raiz para a futura landing institucional da DumTech.

**Architecture:** A mudança é feita em duas camadas independentes: (1) o código-fonte passa a apontar para os novos caminhos, gerando novos builds; (2) o servidor recebe redirects 301 permanentes nos caminhos antigos — o que garante que todo cliente, mesmo em versões muito antigas que nunca atualizam, continue sendo atendido sem perceber nada. O celular PWA é tratado como caso especial: como a Service Worker tem escopo fixo, o conteúdo é servido nos dois caminhos simultaneamente (sem redirect) enquanto houver usuários na URL antiga.

**Tech Stack:** Python 3.11, PowerShell 5.1, Apache `.htaccess`, HTML/JS ES modules, Supabase SQL migrations.

**Spec:** este arquivo é o spec.

## Global Constraints

- O hostname deve continuar sendo exatamente `dumtechsolution.com` (sem `www`) — `core/versao.py` verifica o hostname do link de atualização e recusaria qualquer outra coisa.
- Todos os redirects são 301 permanentes (nunca 302) — browsers e Python `requests` seguem 301 automaticamente.
- Os redirects 301 do `.htaccess` **nunca são removidos** — há clientes em versões muito antigas que nunca atualizam.
- Nenhum arquivo de produção existente pode sair do ar antes de o redirect correspondente estar no ar.
- A ordem correta é sempre: **servidor primeiro, código depois** (sobe os novos caminhos + redirects → só então gera novo build).

---

## Mapa de arquivos

| Arquivo | O que muda |
|---|---|
| `src/dumtech/core/loja.py` | `URL_PADRAO` e `URL_GUIA` |
| `painel/js/config.js` | `LOJA_URL`, `DOWNLOAD_URL`, `GUIA_PDF_URL` |
| `build/instalador.iss` | `AppPublisherURL`, `AppSupportURL`, `AppUpdatesURL` |
| `landingpage/index.html` | JSON-LD `url` e `logo` |
| `landingpage/guia/pdf.html` | Todos os links `dumtechsolution.com/...` |
| `landingpage/agendar/index.html` | Link de rodapé `?origem=agendar` |
| `landingpage/passo-a-passo/passo.js` | Constante `ONLINE` |
| `landingpage/celular/manifest.webmanifest` | Campo `id` |
| `landingpage/.htaccess` | Novas regras de rewrite para `/dumtechhub/agendar/...` + redirects 301 dos caminhos antigos |
| `tools/publicar_site.ps1` | Destino de cada pasta no `build/site/` |
| `tools/lancar_versao.ps1` | URL do instalador versionado |
| `tools/paginas_de_kit.mjs` | Constante `ENDERECO` |
| `tests/test_versao.py` | Atualizar `DUMTECH_URL_LOJA` e URLs de teste |
| `supabase/migrations/YYYYMMDDHHMMSS_path_dumtechhub.sql` | `replace()` nas tabelas `hub_versoes` e `hub_lancamentos` |

---

## Tarefa 1 — Atualizar URL_PADRAO no Python

**Files:**
- Modify: `src/dumtech/core/loja.py:39-43`
- Modify: `tests/test_versao.py:57-70`

**Interfaces:**
- Produces: `URL_PADRAO = "https://dumtechsolution.com/dumtechhub"` — usado por `url_base()`, `url_compra()`, `url_tutoriais()`, `PAGINA_DOWNLOAD` em `main_window.py` e `celular.py`.

---

- [ ] **Passo 1: Rodar os testes antes de mexer**

```powershell
python -m pytest tests/test_versao.py -v
```
Expected: 9 passed. Se algum falhar, pare e investigue.

- [ ] **Passo 2: Atualizar `URL_PADRAO` e `URL_GUIA`**

Em `src/dumtech/core/loja.py`, linhas 39–43:

```python
URL_PADRAO = "https://dumtechsolution.com/dumtechhub"

#: onde o cliente pede ajuda e le o passo a passo (tela Sobre do Hub)
WHATSAPP_SUPORTE = "5511978042160"
URL_GUIA = "https://dumtechsolution.com/dumtechhub/guia/"
```

- [ ] **Passo 3: Atualizar os testes para o novo caminho**

Em `tests/test_versao.py`, método `setUp` e `test_endereco_da_loja_passa`:

```python
def setUp(self) -> None:
    self.enterContext(mock.patch.dict(
        os.environ, {"DUMTECH_URL_LOJA": "https://dumtechsolution.com/dumtechhub"}))

def test_endereco_da_loja_passa(self) -> None:
    for bom in ("https://dumtechsolution.com/dumtechhub/baixar/",
                "https://DUMTECHSOLUTION.com/dumtechhub/baixar/DumTech-Hub-Setup.exe"):
        self.assertEqual(endereco_confiavel(bom), bom)

def test_qualquer_outro_endereco_cai_no_padrao(self) -> None:
    for golpe in ("https://dumtechsolution.com.golpe.com/x.exe",
                  "http://dumtechsolution.com/dumtechhub/baixar/",   # sem https
                  "https://mega.nz/instalador.exe",
                  "javascript:alert(1)", "", None):
        self.assertEqual(endereco_confiavel(golpe, "PADRAO"), "PADRAO", golpe)
```

Nota: `endereco_confiavel` verifica **apenas o hostname** (`dumtechsolution.com`), não o path. Os testes antigos passavam porque `setUp` fixava o env com o host certo. A mudança aqui é só nos valores de exemplo nos testes — a lógica de segurança não muda.

- [ ] **Passo 4: Rodar os testes**

```powershell
python -m pytest tests/test_versao.py -v
```
Expected: 9 passed.

- [ ] **Passo 5: Commit**

```powershell
git add src/dumtech/core/loja.py tests/test_versao.py
git commit -m "feat: URL_PADRAO aponta para /dumtechhub"
```

---

## Tarefa 2 — Atualizar configs do frontend

**Files:**
- Modify: `painel/js/config.js:23-26`
- Modify: `landingpage/index.html:32-33`
- Modify: `landingpage/agendar/index.html:105`
- Modify: `landingpage/passo-a-passo/passo.js:12`
- Modify: `landingpage/guia/pdf.html` (vários trechos)
- Modify: `landingpage/celular/manifest.webmanifest:1`

---

- [ ] **Passo 1: Atualizar `painel/js/config.js`**

Substituir as linhas 23–26:

```javascript
  LOJA_URL: "https://dumtechsolution.com/dumtechhub",
  DOWNLOAD_URL: "https://dumtechsolution.com/dumtechhub/baixar/",
  // o guia em PDF que vai ANEXADO na mensagem da venda do Mercado Livre
  GUIA_PDF_URL: "https://dumtechsolution.com/dumtechhub/guia/Guia-DumTech-Hub.pdf",
```

- [ ] **Passo 2: Atualizar JSON-LD em `landingpage/index.html`**

Substituir as linhas 32–33:

```html
  "url": "https://dumtechsolution.com/dumtechhub/",
  "logo": "https://dumtechsolution.com/dumtechhub/logo-dumtech.png"
```

- [ ] **Passo 3: Atualizar link de rodapé em `landingpage/agendar/index.html`**

Linha 105 — substituir:
```html
  <a href="https://dumtechsolution.com/dumtechhub/?origem=agendar" rel="noopener">Agendamento online por <strong>DumTech</strong></a>
```

- [ ] **Passo 4: Atualizar constante `ONLINE` em `landingpage/passo-a-passo/passo.js`**

Linha 12:
```javascript
const ONLINE = "https://dumtechsolution.com/dumtechhub/videos/";
```

- [ ] **Passo 5: Atualizar links em `landingpage/guia/pdf.html`**

Substituir todas as ocorrências (use busca+substituição, não edição manual linha por linha):
- `https://dumtechsolution.com/baixar/` → `https://dumtechsolution.com/dumtechhub/baixar/`
- `dumtechsolution.com/baixar` → `dumtechsolution.com/dumtechhub/baixar`
- `https://dumtechsolution.com/guia/` → `https://dumtechsolution.com/dumtechhub/guia/`
- `https://dumtechsolution.com/` → `https://dumtechsolution.com/dumtechhub/`
- `dumtechsolution.com/guia` → `dumtechsolution.com/dumtechhub/guia`

Verificação: após a substituição, não deve restar nenhuma ocorrência de `dumtechsolution.com/` sem `/dumtechhub` logo depois:
```powershell
Select-String -Path "landingpage/guia/pdf.html" -Pattern 'dumtechsolution\.com/(?!dumtechhub)'
```
Expected: sem resultados.

- [ ] **Passo 6: Atualizar `id` do manifest do celular PWA**

Em `landingpage/celular/manifest.webmanifest`, alterar somente o campo `id`:
```json
  "id": "/dumtechhub/celular/",
```

Nota: `start_url: "./"` e `scope: "./"` são relativos — continuam corretos quando servidos de `/dumtechhub/celular/`. O `id` antigo `/celular/` era absoluto e apontava para o caminho antigo.

- [ ] **Passo 7: Commit**

```powershell
git add painel/js/config.js landingpage/index.html landingpage/agendar/index.html landingpage/passo-a-passo/passo.js landingpage/guia/pdf.html landingpage/celular/manifest.webmanifest
git commit -m "feat: URLs do frontend apontam para /dumtechhub"
```

---

## Tarefa 3 — Atualizar instalador e ferramentas de build

**Files:**
- Modify: `build/instalador.iss:20-22`
- Modify: `tools/lancar_versao.ps1:127-142`
- Modify: `tools/paginas_de_kit.mjs:24`

---

- [ ] **Passo 1: Atualizar `build/instalador.iss`**

Linhas 20–22:
```ini
AppPublisherURL=https://dumtechsolution.com/dumtechhub
AppSupportURL=https://dumtechsolution.com/dumtechhub/guia/
AppUpdatesURL=https://dumtechsolution.com/dumtechhub/baixar/
```

- [ ] **Passo 2: Atualizar `tools/lancar_versao.ps1`**

Substituir as três ocorrências de URL do instalador (linhas 127, 130, 142):
```powershell
# linha 127
Write-Host "     https://dumtechsolution.com/dumtechhub/baixar/$nome"
# linha 130
Write-Host "       URL:     https://dumtechsolution.com/dumtechhub/baixar/$nome"
# linha 142
$url = "https://dumtechsolution.com/dumtechhub/baixar/$nome"
```

- [ ] **Passo 3: Atualizar `tools/paginas_de_kit.mjs`**

Linha 24:
```javascript
const ENDERECO = "https://dumtechsolution.com/dumtechhub";
```

- [ ] **Passo 4: Commit**

```powershell
git add build/instalador.iss tools/lancar_versao.ps1 tools/paginas_de_kit.mjs
git commit -m "feat: ferramentas de build apontam para /dumtechhub"
```

---

## Tarefa 4 — Atualizar `.htaccess` (routing + redirects 301)

Esta é a tarefa mais crítica. O `.htaccess` novo precisa:
1. Manter www→raiz e http→https (igual ao atual).
2. Redirecionar todos os caminhos antigos para os novos com 301.
3. Mover a regra de `/agendar/<loja>` para funcionar no novo caminho `/dumtechhub/agendar/<loja>`.
4. Mover a regra de `/kit` → `/#plano`.

**Files:**
- Modify: `landingpage/.htaccess`

---

- [ ] **Passo 1: Adicionar as regras de redirect e rewrite ao `.htaccess`**

Substituir a seção `<IfModule mod_rewrite.c>` completa:

```apache
<IfModule mod_rewrite.c>
  RewriteEngine On

  # 1) "www" sempre vira a raiz do dominio.
  #
  #    Tres coisas exigem exatamente o mesmo host:
  #      - core/versao.py  so aceita atualizacao vinda do host compilado no .exe
  #      - a Edge Function `checkout` devolve UM Access-Control-Allow-Origin
  #      - core/loja.py    so leva o codigo do cliente para a nossa loja
  RewriteCond %{HTTP_HOST} ^www\.(.+)$ [NC]
  RewriteRule ^ https://%1%{REQUEST_URI} [L,R=301]

  # 2) sempre https
  RewriteCond %{HTTPS} !=on
  RewriteCond %{HTTP:X-Forwarded-Proto} !=https
  RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]

  # 3) nada de arquivo de desenvolvimento publicado
  RewriteRule ^(tests/|servidor\.mjs|package\.json|README\.md|_headers|netlify\.toml) - [F,L]

  # ---------------------------------------------------------------------- #
  # REDIRECTS 301 — caminhos antigos → novos.                              #
  # NUNCA REMOVER: clientes em versoes muito antigas apontam para ca.       #
  # O 301 e seguido automaticamente pelo browser, pelo Python requests e    #
  # pelo Hub independentemente da versao instalada.                         #
  # ---------------------------------------------------------------------- #

  # 4a) link de baixar com versao no nome: DumTech-Hub-Setup-X.Y.Z.exe
  RewriteRule ^baixar/(DumTech-Hub-Setup[^/]*)$ /dumtechhub/baixar/$1 [L,R=301]

  # 4b) resto da pasta /baixar/
  RewriteRule ^baixar/(.*)$ /dumtechhub/baixar/$1 [L,R=301]

  # 4c) painel
  RewriteRule ^painel/(.*)$ /dumtechhub/painel/$1 [L,R=301]
  RewriteRule ^painel$ /dumtechhub/painel/ [L,R=301]

  # 4d) guia
  RewriteRule ^guia/(.*)$ /dumtechhub/guia/$1 [L,R=301]
  RewriteRule ^guia$ /dumtechhub/guia/ [L,R=301]

  # 4e) agendamento: o link /agendar/<loja> e enviado por e-mail e WhatsApp
  #     para os clientes finais - NUNCA pode dar 404.
  RewriteRule ^agendar/(.*)$ /dumtechhub/agendar/$1 [L,R=301]

  # 4f) celular: NÃO usa redirect - serve de ambos os caminhos simultaneamente
  #     porque a Service Worker tem escopo fixo e perderia o cache offline.
  #     O publicar_site.ps1 copia o conteudo para os DOIS destinos no servidor.
  # (sem regra aqui)

  # 4g) demais secoes
  RewriteRule ^pedido/(.*)$ /dumtechhub/pedido/$1 [L,R=301]
  RewriteRule ^pedido$ /dumtechhub/pedido/ [L,R=301]
  RewriteRule ^passo-a-passo/(.*)$ /dumtechhub/passo-a-passo/$1 [L,R=301]
  RewriteRule ^passo-a-passo$ /dumtechhub/passo-a-passo/ [L,R=301]
  RewriteRule ^videos/(.*)$ /dumtechhub/videos/$1 [L,R=301]

  # 4h) kit: o link antigo (/kit/comercio/...) continua levando ao plano
  RewriteRule ^kit(/.*)?$ /dumtechhub/#plano [NE,L,R=302]

  # ---------------------------------------------------------------------- #
  # ROUTING do Hub em /dumtechhub/                                          #
  # ---------------------------------------------------------------------- #

  # 5) o link de agendamento de cada empresa: /dumtechhub/agendar/<endereco>
  #    abre a mesma pagina, que le o endereco e pergunta ao servidor
  RewriteRule ^dumtechhub/agendar/[a-z0-9-]+/?$ dumtechhub/agendar/index.html [L]

  # 6) kit agora dentro de /dumtechhub
  RewriteRule ^dumtechhub/kit(/.*)?$ /dumtechhub/#plano [NE,L,R=302]
</IfModule>
```

- [ ] **Passo 2: Verificar se não quebrou a regra de bloqueio de dev-files**

Certificar que a linha 3 ainda bloqueia `tests/`, `servidor.mjs`, `package.json`, `README.md`, `_headers`, `netlify.toml` — ela já estava assim, apenas confirmar que ficou intacta.

- [ ] **Passo 3: Commit**

```powershell
git add landingpage/.htaccess
git commit -m "feat: .htaccess com redirects 301 dos caminhos antigos para /dumtechhub"
```

---

## Tarefa 5 — Atualizar `publicar_site.ps1` para publicar em `/dumtechhub/`

O script monta `build/site/` antes de enviar. A estrutura atual coloca tudo na raiz. A nova estrutura coloca o Hub em `build/site/dumtechhub/` e deixa a raiz livre.

**Files:**
- Modify: `tools/publicar_site.ps1`

**Noção do que muda internamente:**
```
Hoje:   build/site/              ← landingpage/
        build/site/painel/       ← painel/
        build/site/baixar/       ← instaladores
        build/site/guia/         ← PDF

Novo:   build/site/              ← raiz (apenas .htaccess por enquanto)
        build/site/dumtechhub/   ← landingpage/
        build/site/dumtechhub/painel/  ← painel/
        build/site/dumtechhub/baixar/  ← instaladores
        build/site/dumtechhub/guia/    ← PDF
        build/site/celular/      ← cópia ADICIONAL (compatibilidade PWA)
```

---

- [ ] **Passo 1: Localizar os 5 blocos a alterar**

No arquivo `tools/publicar_site.ps1`, identificar os seguintes comentários (são os pontos de modificação):
- `1/5  Loja...` — onde `landingpage/` é copiado para `$saida`
- `2/5  Painel...` — onde `painel/` é copiado para `$saida\painel`
- `3/5  Instalador e guia em PDF...` — onde o exe vai para `$saida\baixar\`
- O bloco que copia os instaladores versionados para `$saida\baixar\`
- As linhas de `Write-Host` finais com as URLs

- [ ] **Passo 2: Alterar o bloco `1/5 Loja`**

Substituir as linhas do bloco `1/5` para copiar para `$hub` em vez de `$saida`:

```powershell
Write-Host "1/5  Loja..." -ForegroundColor Cyan
$hub = Join-Path $saida "dumtechhub"
New-Item -ItemType Directory -Force $hub | Out-Null
Get-ChildItem landingpage -Force | Where-Object { $fora -notcontains $_.Name } |
  ForEach-Object { Copy-Item $_.FullName (Join-Path $hub $_.Name) -Recurse -Force }
if (-not (Test-Path (Join-Path $hub ".htaccess"))) {
  throw "O .htaccess da loja nao entrou no pacote."
}
# O .htaccess na RAIZ do site (www/https + redirects 301) é o mesmo arquivo.
# Copiamos ele para a raiz TAMBEM para que o Apache da HostGator o leia primeiro.
Copy-Item (Join-Path $hub ".htaccess") (Join-Path $saida ".htaccess") -Force

# Celular: servido nos dois caminhos (novo + legado) para nao quebrar PWAs instalados.
$celularNovo  = Join-Path $hub "celular"
$celularVelho = Join-Path $saida "celular"
if (Test-Path $celularNovo) {
  Copy-Item $celularNovo $celularVelho -Recurse -Force
  # O manifest na copia legada mantém o id antigo (/celular/) para que o PWA
  # já instalado continue sendo reconhecido pelo browser.
  $manifestVelho = Join-Path $celularVelho "manifest.webmanifest"
  if (Test-Path $manifestVelho) {
    (Get-Content $manifestVelho -Raw) -replace '"/dumtechhub/celular/"', '"/celular/"' |
      Set-Content $manifestVelho -Encoding UTF8
  }
}
```

- [ ] **Passo 3: Alterar o bloco `2/5 Painel`**

```powershell
Write-Host "2/5  Painel..." -ForegroundColor Cyan
$painel = Join-Path $hub "painel"
New-Item -ItemType Directory -Force $painel | Out-Null
Get-ChildItem painel -Force | Where-Object { $fora -notcontains $_.Name } |
  ForEach-Object { Copy-Item $_.FullName (Join-Path $painel $_.Name) -Recurse -Force }
if (-not (Test-Path (Join-Path $painel ".htaccess"))) {
  throw "O .htaccess do painel nao entrou no pacote - o painel ficaria indexavel e sem https."
}
```

- [ ] **Passo 4: Alterar o bloco `3/5 Instalador e guia em PDF`**

Substituir os destinos do `Copy-Item` do instalador e do PDF:

```powershell
# instalador generico
Copy-Item $instalador (Join-Path $hub "baixar\DumTech-Hub-Setup.exe") -Force

# instaladores versionados
$versoes = Join-Path $raiz "build\versoes"
if (Test-Path $versoes) {
  Get-ChildItem $versoes -Filter "DumTech-Hub-Setup-*.exe" |
    ForEach-Object { Copy-Item $_.FullName (Join-Path $hub "baixar\$($_.Name)") -Force }
}
```

E o destino do PDF:

```powershell
$pdf = Join-Path $hub "guia\Guia-DumTech-Hub.pdf"
$pagina = "file:///" + ((Join-Path $hub "guia\pdf.html") -replace "\\", "/")
```

- [ ] **Passo 5: Atualizar as linhas `Write-Host` de URLs no final do script**

```powershell
Write-Host "  Loja:        https://dumtechsolution.com/dumtechhub/"
Write-Host "  Baixar:      https://dumtechsolution.com/dumtechhub/baixar/"
Write-Host "  Guia (PDF):  https://dumtechsolution.com/dumtechhub/guia/Guia-DumTech-Hub.pdf"
Write-Host "  Painel:      https://dumtechsolution.com/dumtechhub/painel/"
```

Localizar também a linha que faz `Invoke-WebRequest` para verificar o site ao vivo e atualizar a URL:

```powershell
$r = Invoke-WebRequest -Uri "https://dumtechsolution.com/dumtechhub/" -UseBasicParsing -MaximumRedirection 3 -TimeoutSec 20
```

- [ ] **Passo 6: Testar o script em modo dry-run**

```powershell
powershell -ExecutionPolicy Bypass -File tools\publicar_site.ps1 -SemPublicar
```

Expected: script completa sem erros; verificar que `build\site\dumtechhub\index.html` existe e `build\site\celular\manifest.webmanifest` existe com `"id": "/celular/"` (o id legado).

- [ ] **Passo 7: Verificar que o manifest legado tem o id certo**

```powershell
Select-String -Path "build\site\celular\manifest.webmanifest" -Pattern '"id"'
```
Expected: `"id": "/celular/"` (sem `/dumtechhub`).

```powershell
Select-String -Path "build\site\dumtechhub\celular\manifest.webmanifest" -Pattern '"id"'
```
Expected: `"id": "/dumtechhub/celular/"`.

- [ ] **Passo 8: Commit**

```powershell
git add tools/publicar_site.ps1
git commit -m "feat: publicar_site monta Hub em /dumtechhub e mantém /celular legado"
```

---

## Tarefa 6 — Migration SQL para caminhos no banco

O banco guarda o endereço do instalador em `hub_versoes` e `hub_lancamentos`. O Hub compara o hostname e aceita o link; o path pode mudar. Mesmo assim, é bom que o banco reflita o endereço real para diagnóstico e para que futuras versões antigas (que nunca atualizaram) também possam receber o novo link registrado se buscarem no banco.

**Files:**
- Create: `supabase/migrations/20261130120000_path_dumtechhub.sql`

---

- [ ] **Passo 1: Criar o arquivo de migration**

```sql
-- ============================================================================
-- Migração de path: /baixar/ → /dumtechhub/baixar/
--
-- Atualiza os endereços armazenados nas tabelas de versão e lançamentos para
-- refletir a nova estrutura de URL. O Hub valida apenas o hostname (não o path),
-- então clientes antigos que receberem o link antigo via redirect 301 do
-- .htaccess continuam funcionando mesmo sem esta migration rodar.
--
-- Roda duas vezes sem estrago: só troca o que ainda estiver no path antigo.
-- ============================================================================

update public.hub_versoes
   set url           = replace(url,
                               'dumtechsolution.com/baixar/',
                               'dumtechsolution.com/dumtechhub/baixar/'),
       atualizado_em = now()
 where url like '%dumtechsolution.com/baixar/%';

update public.hub_lancamentos
   set url           = replace(url,
                               'dumtechsolution.com/baixar/',
                               'dumtechsolution.com/dumtechhub/baixar/'),
       atualizado_em = now()
 where url like '%dumtechsolution.com/baixar/%';

-- Os comunicados (anúncios do Início) também guardam endereço.
-- Links no path antigo deixariam de ser reconhecidos por e_da_loja().
update public.comunicados
   set link          = replace(link,
                               'dumtechsolution.com/',
                               'dumtechsolution.com/dumtechhub/'),
       atualizado_em = now()
 where link like '%dumtechsolution.com/%'
   and link not like '%dumtechsolution.com/dumtechhub/%';
```

- [ ] **Passo 2: Commit**

```powershell
git add supabase/migrations/20261130120000_path_dumtechhub.sql
git commit -m "feat: migration atualiza paths /baixar → /dumtechhub/baixar no banco"
```

---

## Tarefa 7 — Atualizar variável de ambiente no Supabase (passo manual)

**Não é código — é configuração no painel do Supabase.**

A Edge Function `checkout` e `mensalidade` usam o segredo `DUMTECH_SITE_URL` para:
- Montar URLs de retorno do pagamento
- Definir o `Access-Control-Allow-Origin` do CORS

---

- [ ] **Passo 1: Abrir o painel do Supabase**

Ir para: https://supabase.com/dashboard/project/kpiyhhmtteojqxhhmcyr/settings/vault

- [ ] **Passo 2: Atualizar o segredo `DUMTECH_SITE_URL`**

```
Valor atual:   https://dumtechsolution.com
Novo valor:    https://dumtechsolution.com/dumtechhub
```

- [ ] **Passo 3: Verificar as Edge Functions dependentes**

As funções `checkout` e `mensalidade` leem `DUMTECH_SITE_URL` em tempo de execução — a mudança tem efeito imediato, sem re-deploy.

Confirmar que a variável foi salva acessando:
https://supabase.com/dashboard/project/kpiyhhmtteojqxhhmcyr/settings/vault

---

## Tarefa 8 — Publicar e verificar no ar

**Esta tarefa roda DEPOIS de todas as anteriores estarem no código** e garante que as URLs novas funcionam antes de confirmar a migração como concluída.

---

- [ ] **Passo 1: Gerar o build do instalador**

```powershell
powershell -ExecutionPolicy Bypass -File build\build.ps1
```

- [ ] **Passo 2: Publicar o site**

```powershell
powershell -ExecutionPolicy Bypass -File tools\publicar_site.ps1
```

- [ ] **Passo 3: Verificar as URLs novas funcionam**

```powershell
# Hub landing
Invoke-WebRequest "https://dumtechsolution.com/dumtechhub/" -UseBasicParsing | Select-Object StatusCode
# Esperado: 200

# Download
Invoke-WebRequest "https://dumtechsolution.com/dumtechhub/baixar/DumTech-Hub-Setup.exe" -UseBasicParsing -MaximumRedirection 0 | Select-Object StatusCode
# Esperado: 200

# Painel
Invoke-WebRequest "https://dumtechsolution.com/dumtechhub/painel/" -UseBasicParsing | Select-Object StatusCode
# Esperado: 200
```

- [ ] **Passo 4: Verificar que os redirects 301 funcionam (compatibilidade legada)**

```powershell
# Testar redirect do caminho antigo de baixar
$r = Invoke-WebRequest "https://dumtechsolution.com/baixar/" -UseBasicParsing -MaximumRedirection 0 -ErrorAction SilentlyContinue
Write-Host "Status: $($r.StatusCode)"   # Esperado: 301
Write-Host "Location: $($r.Headers.Location)"  # Esperado: /dumtechhub/baixar/

# Testar redirect do painel
$r = Invoke-WebRequest "https://dumtechsolution.com/painel/" -UseBasicParsing -MaximumRedirection 0 -ErrorAction SilentlyContinue
Write-Host "Status: $($r.StatusCode)"   # Esperado: 301
```

- [ ] **Passo 5: Verificar celular legado (sem redirect)**

```powershell
$r = Invoke-WebRequest "https://dumtechsolution.com/celular/" -UseBasicParsing -MaximumRedirection 0
Write-Host "Status: $($r.StatusCode)"   # Esperado: 200 (não 301 — serve direto)
```

- [ ] **Passo 6: Rodar migration no Supabase**

```powershell
npx supabase db push
```
ou aplicar `supabase/migrations/20261130120000_path_dumtechhub.sql` manualmente pelo SQL Editor do Supabase.

- [ ] **Passo 7: Verificar migration idempotente**

Rodar o SQL do migration duas vezes no SQL Editor. Expected: `0 rows affected` na segunda execução (cláusula `where` garante isso).

---

## Resumo da ordem de execução no servidor

```
Tarefa 1 → Tarefa 2 → Tarefa 3 → Tarefa 4 → Tarefa 5 → Tarefa 6 → Tarefa 7 (manual)
     ↓
Tarefa 8 (publicar + verificar) — só depois de todas acima
```

Clientes com qualquer versão instalada continuam funcionando durante e após toda a migração, porque:
- O `.htaccess` com 301 entra junto com os novos arquivos na mesma publicação
- Nunca há um momento em que `/baixar/` não funciona
