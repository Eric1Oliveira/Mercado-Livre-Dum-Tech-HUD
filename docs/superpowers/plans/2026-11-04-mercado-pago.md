# Mensalidade automatica pelo Mercado Pago - Plano de implementacao

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a assinatura mensal passa a ser cobrada no cartao pelo Mercado Pago, sem o Eric agir em cada venda (confirmacao, em dia, falha, cancelamento, conferencia diaria, lembrete do teste, pedido abandonado).

**Architecture:** o banco ganha as colunas do MP, o miolo das acoes sem portao (o painel continua com portao; o servidor chama o miolo por funcoes `dumtech_mp_*` so de `service_role`) e uma chave geral `cobranca_automatica`. A Edge Function `mensalidade` ganha `mp.ts` (cliente da API + `x-signature`) e as rotas `assinar`, `mp` (webhook) e `rotina`. O site embute o Card Payment Brick; o painel perde os links e ganha o cartao do MP.

**Tech Stack:** Postgres/PL-pgSQL (Supabase, testes no PGlite), Edge Functions Deno/TypeScript (testes `node --test`), JS puro no site e no painel, SDK `https://sdk.mercadopago.com/js/v2`.

**Spec:** `docs/superpowers/specs/2026-11-04-mercado-pago-design.md`

## Global Constraints

- Licenca vitalicia: nenhuma funcao nova a altera; check `vitalicia => mp_assinatura is null`; cadastro vitalicio nao cria pedido.
- O preco SEMPRE sai do pedido gravado no servidor; o navegador so mostra.
- O webhook nunca acredita no corpo: confere `x-signature` e busca o recurso na API do MP.
- Toda funcao SQL nova: `security definer set search_path = ''`, nomes qualificados, `revoke ... from public, anon, authenticated` e grant so a quem chama.
- Textos para o cliente: frases completas, acolhedoras, sem termo tecnico (memoria "textos amigaveis").
- Nada no Hub (sem versao nova). Checkout avulso antigo (`checkout/`, `pedido/`) intocado.
- Testes: `cd supabase && node tests/rodar.mjs`; `node --test supabase/functions/tests/*.test.mjs`; `cd landingpage && npm test`; `cd painel && node --test tests/*.test.mjs`.
- Commit so quando o Eric pedir (memoria "commitar inclui push").

## Precos e planos (pesquisa de 04/11/2026)

Referencias: Bling Cobalto R$ 60 / Titanio R$ 120 (com NF-e, 30 dias gratis);
Kyte US$ 9,99-19,99; Conta Azul R$ 119; Omie e Bling por CNPJ R$ 99; Nibo
R$ 79; eHair (salao) R$ 149,90; GestaoClick a partir de R$ 59,90. O DumTech Hub
nao emite NF-e e roda no Windows sem internet: a base fica abaixo do Bling
Cobalto, e os planos por ramo ficam abaixo do concorrente do ramo.

| Item | Modulos | Preco/mes | Montado sairia |
|---|---|---|---|
| Base | Vendas, Estoque, Financeiro | R$ 49,90 | - |
| Adicional avulso | cada um | R$ 19,90 | - |
| **Loja** | base + Clientes | R$ 59,90 | R$ 69,80 |
| **Beleza** | base + Agenda + Clientes | R$ 69,90 | R$ 89,70 |
| **Assistencia** | base + Ordem de Servico + Orcamentos + Clientes | R$ 79,90 | R$ 109,60 |
| **Completo** (destaque) | os 7 | R$ 89,90 | R$ 129,50 |

Escada de R$ 10 entre planos: o Completo custa so R$ 10 a mais que o
Assistencia, entao vira a escolha obvia. Teste continua 7 dias, 1 computador.

## Arquivos

| Arquivo | Responsabilidade |
|---|---|
| `supabase/migrations/20261105120000_mercado_pago.sql` (novo) | colunas, tabelas, miolo + portao, `dumtech_mp_*`, cadastro com segredo, vitrine com `automatica` |
| `supabase/tests/mercado_pago_test.sql` (novo) | travas do vitalicio, miolo, permissoes, cadastro, rotina |
| `supabase/seeds/precos_2026_11.sql` (novo) | os precos e planos acima (roda uma vez em producao) |
| `supabase/agendar_rotina.sql` (novo) | `pg_cron` + `pg_net` + Vault (roda uma vez) |
| `supabase/functions/mensalidade/mp.ts` (novo) | cliente da API do MP, `x-signature`, motivo de recusa amigavel, mapa aviso -> acao |
| `supabase/functions/mensalidade/nucleo.ts` | rotas `cadastro` (segredo), `assinar`, `mp`, `rotina`, `admin` agindo no MP; e-mails |
| `supabase/functions/mensalidade/index.ts` | segredos novos, rotas, CORS |
| `supabase/functions/tests/mercado-pago.test.mjs` (novo) | `mp.ts` |
| `supabase/functions/tests/mensalidade.test.mjs` | rotas novas e mudancas |
| `landingpage/js/config.js`, `api.js`, `plano.js`, `app.js`, `cartao.js` (novo), `conteudo.js`, `index.html`, `css/inicio.css` | chave publica, `assinar()`, assinavel = automatica, etapa do cartao, textos, CSP |
| `landingpage/tests/plano.test.mjs`, `cartao.test.mjs` (novo) | motor sem links, mensagens da etapa |
| `painel/js/telas/planos.js`, `promocoes.js`, `mensalidades.js`, `hoje.js`, `painel/js/mensalidade.js`, `fila.js` | sem links, cartao do MP + chave geral, ficha com MP, Hoje com avisos do MP |
| `painel/tests/mensalidade.test.mjs`, `fila.test.mjs` | validacoes e fila novas |

---

### Task 1: Banco - colunas, miolo, `dumtech_mp_*`, cadastro e vitrine

**Files:**
- Create: `supabase/migrations/20261105120000_mercado_pago.sql`
- Create: `supabase/tests/mercado_pago_test.sql`
- Modify: `supabase/tests/controle_mensalidade_test.sql` (asserts de `assinavel` por link)

**Interfaces (produz):**
- `licencas.mp_assinatura text unique`, `licencas.mp_situacao text`; check `licencas_mp_vitalicia_check`.
- `assinatura_pedidos.segredo_hash text`, `.mp_assinatura text`, `.inicio_cobranca date`; situacao aceita `processando`.
- `mensalidade_config.cobranca_automatica boolean default false`.
- `mp_avisos(id, tipo, recurso, recebido_em, resultado, erro)`, `mensalidade_lembretes(licenca_id, tipo, enviado_em)`.
- Miolo (sem portao, sem grant): `dumtech__confirmar_assinatura(uuid) jsonb`, `dumtech__cobranca(uuid, text, date) jsonb`, `dumtech__ajustar_assinatura(uuid, uuid, text[], numeric, integer, date, text) jsonb`. As funcoes de hoje viram `portao + miolo`.
- `dumtech_registrar_evento` grava `detalhe.origem` = `current_setting('dumtech.origem', true)`; a visao de eventos mostra "Mercado Pago (automatico)".
- `dumtech_cadastrar_mensal(..., p_segredo_hash text default '')` devolve tambem `pedido` e `caso = 'ja_assina'`.
- service_role: `dumtech_mp_pedido(uuid, text) jsonb`, `dumtech_mp_processando(uuid, boolean) jsonb`, `dumtech_mp_confirmar(uuid, text, text) jsonb`, `dumtech_mp_aplicar(text, text, date, text) jsonb`, `dumtech_mp_aviso(text, text, text, text) void`, `dumtech_mp_assinaturas() setof jsonb`, `dumtech_mp_lembretes() setof jsonb`, `dumtech_mp_limpar_pedidos() integer`.
- admin: `dumtech_mp_da_licenca(uuid) jsonb` (`{mp_assinatura, mp_situacao, valor}`), visao `painel_mp_avisos`.
- vitrine: `dumtech_mensalidade_publica()` ganha `automatica`; `dumtech_plano_json` devolve `assinavel = cobranca_automatica`.

- [ ] **Step 1: Write the failing test** `supabase/tests/mercado_pago_test.sql` (begin ... rollback), cobrindo:
  1. vitalicia com `mp_assinatura` viola o check;
  2. `dumtech_mp_confirmar` em pedido de licenca vitalicia recusa; em teste: licenca vira `assinatura`, `mp_assinatura` gravado, evento com `origem = mercado_pago`, pedido `confirmado`;
  3. `dumtech_mp_pedido` com segredo errado recusa; certo devolve `valor`, `email`, `tipo`, `expira_em`;
  4. `dumtech_mp_processando(p, true)` so passa uma vez (o segundo devolve `ok=false`); `false` devolve para `aguardando`;
  5. `dumtech_mp_aplicar(mp, 'falhou', null, 'authorized')` abre carencia e `mudou=true`; de novo, `mudou=false`; `em_dia` limpa e `mudou=true`; `cancelou` com data passada vira hoje + carencia;
  6. `dumtech_mp_aplicar` com codigo desconhecido devolve `ok=false, erro='licenca'` sem erro;
  7. cadastro com `p_segredo_hash` grava o hash e devolve `pedido`; licenca com `mp_assinatura` e `mp_situacao='authorized'` devolve `caso='ja_assina'` sem pedido; vitalicio nao cria pedido;
  8. `dumtech_mp_lembretes()` devolve o teste que vence em 2 dias uma vez so;
  9. `dumtech_mp_limpar_pedidos()` descarta `aguardando` com mais de 7 dias;
  10. permissoes: `anon` e `authenticated` nao executam nenhuma `dumtech_mp_*` de servico; `dumtech_confirmar_assinatura` continua exigindo o portao;
  11. vitrine: `automatica=false` -> planos `assinavel=false`; `true` -> `assinavel=true`.

- [ ] **Step 2: Run** `cd supabase && node tests/rodar.mjs mercado_pago_test.sql` - Expected: FAIL (funcoes nao existem).
- [ ] **Step 3: Write the migration** (copiar os corpos de `20261104120000` para o miolo, tirando so `perform public.dumtech_painel_portao();`; os wrappers chamam portao + miolo; `dumtech_mp_*` fazem `set_config('dumtech.origem','mercado_pago',true)`, recusam vitalicia e chamam o miolo).
- [ ] **Step 4: Run** todos os testes SQL - Expected: PASS (ajustar `controle_mensalidade_test.sql` onde ele assume `assinavel` por link).

### Task 2: `mp.ts` - cliente do Mercado Pago

**Files:** Create `supabase/functions/mensalidade/mp.ts`, `supabase/functions/tests/mercado-pago.test.mjs`

**Interfaces (produz):**
```ts
export type Buscar = (url: string, init?: RequestInit) => Promise<Response>;
export type MP = { token: string; buscar: Buscar };
export const API_MP = "https://api.mercadopago.com";
export async function assinaturaConfere(segredo: string, cabecalhos: { assinatura: string|null; pedido: string|null }, dataId: string): Promise<boolean>;
export async function criarAssinatura(mp: MP, a: { pedido: string; email: string; token: string; valor: number; motivo: string; inicio: string|null; volta: string }):
  Promise<{ ok: true; id: string; situacao: string } | { ok: false; recusa: string; mensagem: string; temporario: boolean }>;
export async function buscarAssinatura(mp: MP, id: string): Promise<null | { id: string; situacao: string; pedido: string; proxima: string|null }>;
export async function buscarParcela(mp: MP, id: string): Promise<null | { assinatura: string; pagamento: string; situacao: string }>;
export async function mudarValor(mp: MP, id: string, valor: number): Promise<boolean>;
export async function cancelarAssinatura(mp: MP, id: string): Promise<boolean>;
export function acaoDoAviso(tipo: "assinatura"|"parcela", r: {...}): { acao: "confirmar"|"em_dia"|"falhou"|"cancelou"|"nada"; ate?: string|null };
export function mensagemDaRecusa(causa: string): string;
```
`x-signature`: `ts=..,v1=..`; manifesto `id:${dataId.toLowerCase()};request-id:${x-request-id};ts:${ts};`; HMAC-SHA256 hex; comparacao em tempo constante; sem `v1`/`ts` = falso.

- [ ] Testes primeiro: assinatura certa/errada/`data.id` maiusculo/sem cabecalho; corpo do `POST /preapproval` (status `authorized`, `frequency 1 months`, `currency_id BRL`, `external_reference`, `X-Idempotency-Key`); recusa de cartao vira mensagem amigavel; 5xx/rede = `temporario`; mapa de avisos (`approved`->`em_dia`, `rejected`->`falhou`, `cancelled`->`cancelou` com `ate`, `paused`->`falhou`, `authorized`->`confirmar`, resto `nada`).
- [ ] Implementar, rodar `node --test supabase/functions/tests/mercado-pago.test.mjs` - PASS.

### Task 3: Rotas da Edge Function

**Files:** Modify `supabase/functions/mensalidade/nucleo.ts`, `index.ts`, `supabase/functions/tests/mensalidade.test.mjs`

**Interfaces (produz):**
- `cadastro(amb, corpo, ip)` -> `{ok, assinar, pedido, segredo, valor, dias_teste}` (pedido/segredo falsos quando o banco nao criou pedido: resposta igual para todos).
- `assinar(amb, corpo, ip)` corpo `{pedido, segredo, token}` -> `{ok:true}` | `{ok:false, erro:'cartao'|'pedido'|'indisponivel'|..., mensagem}`.
- `aviso(amb, consulta: URLSearchParams, cabecalhos, corpo)` -> `{status}` (200/401/500).
- `rotina(amb, segredo)` -> `{ok, conferidas, lembretes, descartados}`.
- `admin` ganha `mp_status` e, em `cancelou`/`ajustar` (com valor) de licenca com MP, age no MP antes do banco.
- `Ambiente` ganha `mp?: MP`, `segredoWebhook?: string`, `segredoRotina?: string`, `rpcComPapel` ja e o `rpc`.
- E-mails: `lembreteTeste(dias)`, `jaAssina`; textos de InfinitePay -> cartao/Mercado Pago.

- [ ] Testes primeiro para cada rota (sem MP configurado -> `indisponivel`; segredo errado; recusa do cartao devolve pedido para `aguardando`; sucesso confirma e manda e-mail; webhook com assinatura errada 401; webhook aplica e manda e-mail so se `mudou`; vitalicia ignorada; rotina com segredo errado 401).
- [ ] Implementar; `node --test supabase/functions/tests/*.test.mjs` - PASS.

### Task 4: Site - etapa do cartao

**Files:** `landingpage/js/config.js` (`MP_PUBLIC_KEY`), `api.js` (`assinar`), `plano.js` (`automatica`; `CONFIG_PADRAO` com os precos novos; `assinavel` sem links), `cartao.js` (novo: carrega o SDK, monta o Brick, mensagens), `app.js` (depois do cadastro em modo assinar abre a etapa do cartao), `conteudo.js` e `index.html` (textos sem InfinitePay; CSP com `*.mercadopago.com`, `*.mercadolibre.com`, `*.mlstatic.com`), `css/inicio.css`; tests `plano.test.mjs`, `cartao.test.mjs`.

- [ ] Testes: `configDoServidor` le `automatica`; `resumo().assinavel` = `config.automatica`; padrao local nao e assinavel; `mensagemDoCartao` para cada erro; `podeUsarCartao(config)` falso sem chave publica.
- [ ] Implementar; `cd landingpage && npm test` - PASS.

### Task 5: Painel

**Files:** `painel/js/telas/planos.js` (sem links e sem combinacoes; cartao "Mercado Pago" com `mp_status` e a chave `cobranca_automatica`), `promocoes.js` (sem lembrete de link), `mensalidades.js` (bloco do MP, textos), `hoje.js` + `fila.js` (sai `confirmar`; entra `aviso_mp` de `painel_mp_avisos`), `painel/js/mensalidade.js` (validacao sem link); tests `mensalidade.test.mjs`, `fila.test.mjs`.

- [ ] Testes primeiro; implementar; `cd painel && node --test tests/*.test.mjs` - PASS.

### Task 6: Precos, agendamento e lancamento

**Files:** `supabase/seeds/precos_2026_11.sql`, `supabase/agendar_rotina.sql`, `docs/licenciamento.md` (secao Mercado Pago).

- [ ] Seed idempotente (atualiza base/adicionais; insere os 4 planos se nao existir plano com o mesmo nome).
- [ ] Agendamento: `create extension if not exists pg_cron; create extension if not exists pg_net;` segredo no Vault; `cron.schedule('dumtech-rotina', '0 11 * * *', ...)` chamando `net.http_post` com `x-dumtech-rotina`.
- [ ] Rodar todas as baterias; roteiro do sandbox; comandos do Eric.
