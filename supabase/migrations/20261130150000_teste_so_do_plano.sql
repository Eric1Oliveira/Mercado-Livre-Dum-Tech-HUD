-- ============================================================================
-- Teste gratis so do plano: acabou o teste de 7 dias por modulo
--
-- Desde a mensalidade (03/11/2026) a DumTech vende so plano (pacote de
-- modulos), e o teste gratis e o do plano inteiro, pedido no site. O Hub ate a
-- 1.14 ainda oferece "Testar 7 dias gratis" em cada modulo, e Hub instalado
-- nunca perde o botao sozinho - quem nao atualiza fica com ele para sempre.
-- Por isso o corte e AQUI, no servidor: vale para todas as versoes de uma vez.
--
-- A funcao continua existindo, com a mesma assinatura e a mesma permissao:
-- Hub antigo que chama recebe uma recusa com a mensagem pronta (o Hub mostra
-- `mensagem` como veio), em vez de um erro de funcao inexistente.
--
-- Testes de modulo que estivessem correndo continuariam ate vencer (licenca_testes
-- nao e tocada). Em 30/11/2026 nao havia nenhum.
-- ============================================================================

create or replace function public.dumtech_iniciar_teste(
    p_chave   text,
    p_maquina text,
    p_produto text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return jsonb_build_object(
        'ok', false,
        'erro', 'teste_so_do_plano',
        -- so Hub ANTIGO ve esta frase (o novo nao tem mais o botao de testar), e
        -- o botao de compra dele muda de nome por versao: por isso o texto e neutro
        'mensagem', 'O teste grátis agora vale para o plano completo, não para um módulo só. '
                 || 'Para ter este módulo, escolha um plano que o inclua em dumtechsolution.com/dumtechhub.');
end;
$$;
revoke execute on function public.dumtech_iniciar_teste(text, text, text) from public, authenticated;
grant  execute on function public.dumtech_iniciar_teste(text, text, text) to anon;

notify pgrst, 'reload schema';
