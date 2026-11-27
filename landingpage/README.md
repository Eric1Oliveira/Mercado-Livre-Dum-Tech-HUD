# Landing page da DumTech

Site estático (HTML, CSS e JavaScript puro — sem build, sem framework) que
vende o DumTech Hub **por mensalidade** (desde 03/11/2026). Quatro coisas
acontecem na página inicial:

1. **Os planos** — os planos do painel, lado a lado: cartões com as faixas
   alinhadas (subgrid), preço com preço e módulo com módulo, o recomendado em
   escuro e selos informativos (quantos módulos, promoção, "Seu plano atual").
   **Desde 27/11/2026 não há módulo avulso**: o "monte o seu" saiu. Sem plano
   nenhum no painel, a página vende a base sozinha (rede de segurança). O
   **cupom** de balcão virou o resumo do pedido, ao lado do cadastro.
2. **Teste grátis de 7 dias, sem cartão** — nome, e-mail e WhatsApp. A chave
   vai **só por e-mail** (Edge Function `mensalidade`), com o link para baixar.
3. **Assinar** — o mesmo cadastro, e a pessoa segue para o plano da
   InfinitePay com a quantidade de adicionais que escolheu. Quem confirma a
   assinatura é o Eric, no painel (tela Hoje).
4. **Reconhecimento pelo Hub** — quem clica em "Upgrade de plano" (até a
   1.13, "Adquirir novo produto") chega com `?t=…`. Cliente **vitalício** vê
   uma saudação e o WhatsApp: a página esconde o plano e o cadastro, e nunca
   empurra mensalidade para ele. Assinante vê o plano atual marcado; o "Fazer
   upgrade" de um módulo chega com `?kit=agenda` e já escolhe o plano mais
   barato que tem o módulo.

**Só para cliente** (desde 27/11/2026): os tutoriais em vídeo (`passo-a-passo/`)
abrem para quem chega pelo botão do Hub (o mesmo `?t=`) ou que o navegador já
conhece como cliente (`js/memoria.js`); o resto vê o convite para os planos
(`passo-a-passo/acesso.js`). O link "Tutoriais em vídeo" do topo e do rodapé só
aparece para cliente. Baixar e Guia de instalação saíram do rodapé e, como os
vídeos, ficam fora do Google (`<meta name="robots">` e `X-Robots-Tag` no
`.htaccess` para o instalador, o PDF e os vídeos). É uma porta, não um cofre: os
arquivos continuam no endereço de sempre.

O desenho e as decisões estão em
[docs/superpowers/specs/2026-11-03-mensalidade-design.md](../docs/superpowers/specs/2026-11-03-mensalidade-design.md).

## Rodar aqui

```bash
cd landingpage
npm test        # testes do plano, da memoria e das outras paginas (sem navegador)
npm run servir  # http://127.0.0.1:5173
```

Módulos ES não carregam por `file://` — abra sempre pelo servidor.

## Enquanto não há domínio

Esta pasta **viaja dentro do DumTech Hub** (entra no `.exe` pelo
`build/dumtech_hub.spec`). No primeiro clique em "Adquirir novo produto", o Hub
serve a página em `http://127.0.0.1:<porta livre>` e abre o navegador ali.

## Publicar

Copie a pasta inteira para a hospedagem estática (`tools\publicar_site.ps1`).
Não há nada para compilar. Em [js/config.js](js/config.js) ficam o WhatsApp e o
endereço do Supabase.

## Preços, planos, textos e promoções

**Nada disso está no código.** Tudo vem de `dumtech_mensalidade_publica`, numa
chamada só, e é editado no painel:

| No painel | O que muda no site |
|---|---|
| Planos > Planos e preços | os planos (cartões, ordem, de/por e o selo "Recomendado"); a base e o preço por módulo ficam no "avançado" (venda pelo painel e a rede de segurança) |
| Site > Textos do site | todo texto da página, com rascunho, "Ver como fica" (`?previa=1`) e publicar |
| Site > Faixa de aviso | o recado no topo, com datas |
| Planos > Cupons | os cupons dos parceiros (`?cupom=CODIGO` aplica sozinho) |

A vitrine **nunca entrega os links** da InfinitePay: o link volta só depois do
cadastro, e o preço é recalculado no banco. Os padrões de
[js/plano.js](js/plano.js) e [js/conteudo.js](js/conteudo.js) são a rede de
segurança para a página pintar na hora. Vitalício que chega pelo Hub não vê o
plano, o cadastro nem a faixa de aviso.

**Segurança da página:** `index.html` tem Content-Security-Policy (só scripts
desta pasta, rede só para o Supabase do projeto). `?api=` só aceita servidor
neste computador, e `?kit=` só aceita código de módulo.

A resposta do cadastro é **igual para todo mundo** (novo, quem já tem chave,
vitalício): o que muda vai só no e-mail. Assim ninguém descobre quem é cliente
digitando um e-mail.

## Os arquivos da página inicial

| Arquivo | Papel |
|---|---|
| `index.html` | a página |
| `css/inicio.css` | o visual da página inicial (violeta #7353F6, Plus Jakarta Sans, IBM Plex Mono no cupom) |
| `css/estilo.css` | o visual das **outras** páginas (baixar, guia, pedido, termos...) — não mexa nele pela página inicial |
| `js/plano.js` | o motor do plano: os planos, a ordem das linhas dos cartões, o plano atual e o do "Fazer upgrade", cupom, de/por, quem chegou. Puro, sem DOM (`tests/plano.test.mjs`) |
| `js/conteudo.js` | os textos: o padrão, a mistura com o publicado, os marcadores e a prévia. Puro (`tests/conteudo.test.mjs`); o painel também lê os padrões daqui |
| `js/app.js` | liga o motor na tela: os cartões, o cupom, a saudação, o tour e o cadastro |
| `js/api.js` | as chamadas ao Supabase (`carregarMensalidade`, `cadastrar`, `reconhecer`) |
| `js/memoria.js` | quem já visitou (nome, e-mail e o tipo da licença, 90 dias) |
| `js/dados.js` | nome, cor e ícone de cada módulo (os mesmos do programa) |
| `img/` | telas reais do programa (Vendas, Estoque e Financeiro) |

`js/kit.js`, `js/pagamento.js` e `pedido/` são do modelo antigo (módulo avulso
com checkout da InfinitePay): continuam de pé para os pedidos que já existiam e
para as páginas de kit.

## Por que os textos são assim

Quem lê é dono de pequeno negócio: frases completas, o que muda para ele e o
que fazer, sem termo técnico. Cada frase de módulo descreve algo que o programa
faz de fato hoje.
