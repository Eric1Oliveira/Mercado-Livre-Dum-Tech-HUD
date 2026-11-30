-- ============================================================================
-- Migração de path: /baixar/ → /dumtechhub/baixar/
--
-- Atualiza os endereços armazenados nas tabelas de versão e lançamentos para
-- refletir a nova estrutura de URL introduzida em 30/11/2026.
--
-- O Hub valida apenas o hostname (não o path), então clientes antigos que
-- receberem o link antigo via redirect 301 do .htaccess continuam funcionando
-- mesmo sem esta migration ter rodado. A migration apenas faz o banco refletir
-- o endereço real, o que melhora o diagnóstico e garante que novos registros
-- de versão saiam já com o path correto.
--
-- Roda duas vezes sem estrago: a cláusula WHERE só toca o que ainda estiver
-- no path antigo.
-- ============================================================================

-- URL de download da versão publicada (hub_versoes tem uma linha, id = 1)
update public.hub_versoes
   set url           = replace(url,
                               'dumtechsolution.com/baixar/',
                               'dumtechsolution.com/dumtechhub/baixar/'),
       atualizado_em = now()
 where url like '%dumtechsolution.com/baixar/%';

-- Histórico de lançamentos (hub_lancamentos tem uma linha por versão)
-- Nota: hub_lancamentos nao tem coluna atualizado_em, so atualiza a url.
update public.hub_lancamentos
   set url = replace(url,
                     'dumtechsolution.com/baixar/',
                     'dumtechsolution.com/dumtechhub/baixar/')
 where url like '%dumtechsolution.com/baixar/%';

-- Os comunicados (anúncios do Início do Hub) também guardam endereço.
-- Links no path antigo deixariam de ser reconhecidos por e_da_loja():
-- a oferta abriria sem identificar o cliente, que teria de digitar nome
-- e e-mail de novo.
update public.comunicados
   set link          = replace(link,
                               'dumtechsolution.com/',
                               'dumtechsolution.com/dumtechhub/'),
       atualizado_em = now()
 where link like '%dumtechsolution.com/%'
   and link not like '%dumtechsolution.com/dumtechhub/%';
