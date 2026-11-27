# Mensalidade automatica pelo Mercado Pago

Data: 2026-11-04. Pedido do Eric: "reestruturar tudo para o Mercado Pago, o mais
automatico possivel, nao quero ter que agir a cada venda. Nao mexa com os
vitalicios." Arquitetura continua gratis (Supabase free + Edge Functions).

Base: a mensalidade da 1.12.0 (`2026-11-03-mensalidade-design.md`) e o controle
pelo painel (`2026-11-04-controle-da-mensalidade-design.md`). Em producao nao ha
nenhum assinante, teste, link nem pedido de assinatura: nada para migrar.

**Nao muda:** o Hub (nenhuma versao nova), as licencas vitalicias e o checkout
avulso antigo da InfinitePay (`checkout/`, `pedido/`), que atende pedidos antigos.

## Decisoes do Eric

| Tema | Decisao |
|---|---|
| Provedor | **Mercado Pago, "Assinaturas com integracao"** (API de assinatura, `preapproval`, sem plano associado) |
| Abordagem | **A: o servidor calcula o preco e cria a assinatura no MP.** Acabam os links por plano e por combinacao |
| Pagamento | **Cartao de credito recorrente**, 100% automatico. Quem quiser Pix fala no WhatsApp e o Eric ativa pela ficha (excecao, como hoje). Pix recorrente fica para depois |
| Cartao no site | **Card Payment Brick** do MP, embutido na pagina (a pessoa nao sai do site; o cartao nunca passa pelo nosso servidor) |
| Teste gratis | **Continua sem cartao**, 7 dias |
| Troca de plano | **O Eric troca na ficha e o valor no MP muda sozinho**, a partir da proxima cobranca |
| Automacao | O maximo possivel: confirmacao, em dia, falha, cancelamento, conferencia diaria, lembrete do fim do teste e limpeza de pedido abandonado |

## Comportamento do MP que o desenho usa

Da documentacao oficial (assinatura sem plano, pagamento autorizado):

- `POST /preapproval` com `card_token_id`, `payer_email`, `auto_recurring`
  (`frequency: 1`, `frequency_type: "months"`, `transaction_amount`,
  `currency_id: "BRL"`, `start_date`), `reason`, `external_reference`,
  `back_url` e `status: "authorized"` responde **na hora** com a assinatura
  autorizada.
- O MP faz uma cobranca minima para validar o cartao (devolvida) e cobra a 1a
  parcela em ate ~1 hora depois de `start_date`.
- O MP **tenta de novo sozinho** quando o cartao recusa, e **cancela a
  assinatura apos 3 parcelas recusadas**.
- Webhooks (assinados com `x-signature`): `subscription_preapproval` (a
  assinatura mudou) e `subscription_authorized_payment` (cada parcela, criada
  ou atualizada).

## 1. O fluxo de assinar

```
Site "Assinar" (plano montado) -> POST mensalidade/cadastro {assinar: true}
  -> servidor: cliente/licenca como hoje + assinatura_pedidos 'aguardando'
     com o valor calculado no servidor + segredo do pedido
  -> site mostra o Card Payment Brick com o valor
  -> pessoa digita o cartao -> Brick devolve o token
  -> POST mensalidade/assinar {pedido, segredo, token}
  -> servidor cria a assinatura no MP (status authorized)
  -> deu certo: confirma na hora (licenca vira assinatura, modulos ligados,
     e-mail "assinatura confirmada"); o site mostra "Pronto!"
  -> recusou: o site mostra o motivo amigavel e deixa tentar outro cartao
```

- **O preco sai sempre do pedido gravado no servidor**, nunca do navegador.
- **Teste em andamento nao perde dias:** `start_date` = o maior entre agora e o
  fim do teste. Quem assina no 3o dia do teste so e cobrado quando o teste
  acabaria; a licenca ja vira assinatura em dia na hora.
- **Sem cobranca dupla:** licenca que ja tem assinatura do MP ativa nao gera
  pedido novo. A pessoa recebe o e-mail "voce ja assina; para mudar de plano,
  fale com a gente no WhatsApp".
- **Quem chega pelo Hub** (`?t=`) segue o caminho de hoje: o site reconhece a
  licenca e o mesmo fluxo vale.
- **Vitalicio** que pede para assinar: nenhum pedido, nenhuma assinatura; recebe
  o e-mail carinhoso de hoje.
- **MP fora do ar ou nao configurado** (sem chave publica, SDK nao carregou,
  servidor sem token): o site volta ao "Assinar pelo WhatsApp" de hoje.
- **Assinatura cancelada pode voltar:** o MP nao reativa assinatura cancelada,
  entao "assinar de novo" cria uma nova e a licenca passa a apontar para ela.

## 2. O que o MP avisa e o que o sistema faz sozinho

Rota nova `POST mensalidade/mp` (webhook). Para cada aviso:

1. Confere o `x-signature` (HMAC-SHA256 com o segredo do webhook sobre
   `id:<data.id em minusculas>;request-id:<x-request-id>;ts:<ts>;`). Assinatura
   errada: 401, nada acontece.
2. **Nunca acredita no corpo:** busca o recurso direto na API do MP
   (`GET /preapproval/{id}` ou `GET /authorized_payments/{id}`).
3. Grava o aviso em `mp_avisos` (tipo, id do recurso, resultado). Aviso repetido
   nao aplica nada duas vezes (as acoes ja sao idempotentes; o registro mostra
   o historico).
4. Acha a licenca pelo codigo da assinatura do MP. Licenca vitalicia ou
   desconhecida: registra e nao faz nada.

| O MP diz | O sistema faz |
|---|---|
| assinatura `authorized` e o pedido ainda `aguardando` | confirma (cobre o caso de o servidor ter caido depois de criar no MP) |
| parcela paga (`approved`) | **em dia** (tira o aviso, se havia) |
| parcela recusada | **falhou**: abre a carencia (7 dias, aviso gentil). O MP segue tentando; se uma tentativa passar, o aviso some sozinho. A carencia nao se estica a cada recusa (regra que ja existe) |
| assinatura `cancelled` (pela pessoa, pelo MP apos 3 recusas, ou pelo Eric) | **cancelou**, funcionando ate o fim do periodo pago (`next_payment_date` do MP, ou hoje + carencia se ja passou) e depois modo consulta |
| assinatura `paused` | **falhou** (mesma carencia) |

No historico da ficha essas acoes aparecem como **"automatico (Mercado Pago)"**.

Resposta ao MP: 200 sempre que o aviso foi entendido (mesmo que nao tenha
mudado nada); 500 so em erro nosso, para o MP mandar de novo.

## 3. Rotina diaria

Rota `POST mensalidade/rotina`, chamada uma vez por dia pelo `pg_cron` + `pg_net`
do proprio Supabase, com um segredo no cabecalho (`DUMTECH_ROTINA_SEGREDO`):

1. **Conferencia:** para cada licenca de assinatura com codigo do MP, busca a
   assinatura no MP e aplica a tabela da secao 2. Aviso perdido se corrige no
   dia seguinte.
2. **Lembrete do fim do teste:** e-mail 2 dias antes e no ultimo dia, com o
   botao Assinar. Uma vez por licenca por tipo (tabela `mensalidade_lembretes`).
3. **Pedido abandonado:** `assinatura_pedidos` `aguardando` com mais de 7 dias
   vira `descartado` (nao ha nada a cancelar no MP: a assinatura so nasce quando
   o cartao e aceito).

So olha licencas `teste` e `assinatura`. O agendamento fica fora das migrations
(o PGlite dos testes nao tem `pg_cron`): um trecho SQL que o Eric roda uma vez,
guardando o segredo no Vault do Supabase.

## 4. Banco

Migration nova:

- `licencas.mp_assinatura` (texto, unico) e `licencas.mp_situacao` (texto, a
  ultima situacao lida do MP). Regra: **licenca vitalicia nunca tem
  `mp_assinatura`** (check).
- `assinatura_pedidos` ganha `segredo_hash`, `mp_assinatura` e `inicio_cobranca`.
- `mp_avisos`: `id`, `tipo`, `recurso`, `recebido_em`, `resultado`, `erro`.
- `mensalidade_lembretes`: `licenca_id`, `tipo` (`teste_2d` | `teste_fim`),
  `enviado_em`; unico por (licenca, tipo).
- As acoes de hoje (`dumtech_confirmar_assinatura`, `dumtech_cobranca`,
  `dumtech_ajustar_assinatura`) passam a chamar um **miolo sem portao**; o
  portao do painel continua na funcao que o painel chama, e funcoes novas
  `dumtech_mp_*` (so `service_role`) chamam o mesmo miolo. Nenhuma regra
  duplicada.
- `dumtech_registrar_evento` aceita a origem `mercado_pago` (sem administrador).
- **Toda funcao nova recusa licenca vitalicia.**
- As colunas de link (`mensalidade_planos.link`, `promo_link`,
  `mensalidade_combinacoes`, link do cupom) ficam no banco sem uso; somem do
  painel e do site. Limpeza fica para depois.

## 5. Edge Function `mensalidade`

- `mp.ts` (novo, sem Deno, testavel): cliente da API do MP (criar, buscar,
  alterar valor, cancelar assinatura; buscar parcela), conferencia do
  `x-signature` e traducao dos motivos de recusa para frases amigaveis.
- Rotas: `cadastro` (passa a devolver `pedido`, `segredo` e `valor` quando
  `assinar`), **`assinar`** (nova, limite por IP), **`mp`** (webhook),
  **`rotina`** (diaria), `admin` (cancelar e ajustar passam a agir no MP antes do
  banco; se o MP recusar, o banco nao muda e o painel mostra o erro; nova acao
  `mp_status`).
- Segredos (`supabase secrets set`): `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`,
  `DUMTECH_ROTINA_SEGREDO`. Sem token configurado, `assinar` responde
  "indisponivel" e o site oferece o WhatsApp.
- E-mails novos: lembrete do teste (2 dias / ultimo dia), "voce ja assina".
  Os de hoje (confirmada, cobranca nao confirmada, em dia, encerrada) passam a
  sair tambem quando a acao e automatica.

## 6. Site

- `js/config.js` ganha `MP_PUBLIC_KEY` (publica por natureza).
- Etapa do cartao na secao do plano: depois de "Assinar", o Card Payment Brick
  aparece com o valor do mes, o resumo do plano e a frase "Cobranca mensal no
  cartao. Cancele quando quiser."; sucesso, recusa (motivo amigavel + tentar
  outro cartao) e "indisponivel" (WhatsApp).
- CSP: liberar `sdk.mercadopago.com` (script), os dominios do MP que o Brick usa
  (frame e conexao) e nada alem disso.
- Os planos e o "monte o seu" deixam de depender de link: toda combinacao a
  venda tem "Assinar".

## 7. Painel

- **Planos e precos:** saem os campos de link e a lista de combinacoes. Entra o
  cartao "Mercado Pago: conectado (conta X, producao/teste) / nao configurado".
- **Promocoes:** sai o link do cupom e o `promo_link`.
- **Ficha do assinante:** bloco "Cobranca automatica pelo Mercado Pago" (codigo
  e situacao no MP). Cancelou e trocar plano/valor agem no MP. Ativar assinatura
  sem MP (Pix pelo WhatsApp) continua manual.
- **Hoje:** sai "confirmar assinatura". Entra "aviso do Mercado Pago que nao deu
  para aplicar" (de `mp_avisos` com erro).

## 8. Vitalicios (as travas)

1. Check no banco: vitalicia nunca tem `mp_assinatura`.
2. Toda funcao `dumtech_mp_*` e o miolo recusam vitalicia.
3. Webhook e rotina so tocam licencas `teste`/`assinatura`.
4. Cadastro de e-mail vitalicio nao cria pedido nem assinatura.

Cada trava tem teste automatizado.

## 9. Testes

- SQL (PGlite): miolo + portao (admin e service_role chegam, anon nao), as
  quatro travas do vitalicio, sem cobranca dupla, `start_date` respeitando o
  teste, pedido abandonado, lembrete uma vez so, evento "automatico".
- Funcoes (`node --test`): `x-signature` (certo, errado, `data.id` maiusculo,
  sem cabecalho), tabela de avisos -> acoes, idempotencia, MP fora do ar,
  token ausente, rotas `assinar`/`mp`/`rotina`, e-mails novos.
- Site: o motor do plano sem links; etapa do cartao com o MP ausente cai no
  WhatsApp.
- Painel: planos sem links; fila de Hoje com aviso do MP.
- **Ponta a ponta no sandbox do MP** (roteiro escrito no plano): usuarios de
  teste, cartoes de teste aprovado e recusado, "Simular notificacao" do painel
  do MP, cancelar pelo comprador.

## 10. Lancamento (quem roda e o Eric)

1. `npx supabase db push --linked --yes`.
2. `npx supabase secrets set MP_ACCESS_TOKEN=... MP_WEBHOOK_SECRET=... DUMTECH_ROTINA_SEGREDO=...`
   (primeiro com as credenciais **de teste**).
3. `npx supabase functions deploy mensalidade --no-verify-jwt --use-api`.
4. No MP, Webhooks: URL
   `https://kpiyhhmtteojqxhhmcyr.supabase.co/functions/v1/mensalidade/mp`,
   eventos "Planos e assinaturas" e "Vinculacao de assinatura".
5. Rodar o trecho SQL do agendamento diario.
6. Publicar painel e site com a chave publica **de teste**; seguir o roteiro do
   sandbox.
7. Trocar para as credenciais de producao (secrets + chave publica) e publicar
   de novo.

## Fica de fora

- Pix recorrente (acrescenta depois, se o MP liberar na conta).
- O cliente trocar de plano sozinho.
- Cobranca proporcional na troca de plano (o valor novo vale a partir da
  proxima parcela).
- Apagar as colunas de link sem uso.
- Qualquer mudanca para vitalicios.
