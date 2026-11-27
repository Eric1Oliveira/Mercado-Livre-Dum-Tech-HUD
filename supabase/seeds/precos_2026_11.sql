-- =============================================================================
-- Precos e planos prontos da mensalidade (pesquisa de mercado de 04/11/2026).
-- Desenho: docs/superpowers/plans/2026-11-04-mercado-pago.md (secao "Precos").
--
--   base (Vendas, Estoque, Financeiro)        R$ 49,90
--   cada adicional                             R$ 19,90
--   Loja        base + Clientes                R$ 59,90  (montado: 69,80)
--   Beleza      base + Agenda + Clientes       R$ 69,90  (montado: 89,70)
--   Assistencia base + OS + Orcamentos + Cli.  R$ 79,90  (montado: 109,60)
--   Completo    os 7 (recomendado)             R$ 89,90  (montado: 129,50)
--
-- Roda uma vez em producao (o Eric):
--   npx supabase db query --linked -f supabase/seeds/precos_2026_11.sql
-- Pode rodar de novo: so cria o plano que ainda nao existe com o mesmo nome.
-- Quem ja assina continua no valor combinado (licencas.valor_mensal).
-- Depois, tudo se edita no painel: Planos > Planos e precos.
-- =============================================================================

begin;

update public.mensalidade_config set preco_base = 49.90 where id;
update public.mensalidade_modulos set preco = 19.90 where papel = 'adicional';

insert into public.mensalidade_planos (nome, descricao, modulos, preco, destaque, ordem)
select v.nome, v.descricao, v.modulos, v.preco, v.destaque, v.ordem
  from (values
    ('Loja',
     'Para mercadinho, loja de roupas, papelaria e depósito: vender, controlar o estoque e conhecer quem compra.',
     array['VENDAS', 'ESTOQUE', 'FINANCEIRO', 'CLIENTES'], 59.90, false, 1),
    ('Beleza',
     'Para salão, barbearia, estética e manicure: agenda organizada, cliente lembrado e o caixa no lugar.',
     array['VENDAS', 'ESTOQUE', 'FINANCEIRO', 'CLIENTES', 'AGENDA'], 69.90, false, 2),
    ('Assistência',
     'Para assistência técnica, oficina e conserto: o orçamento aprovado vira ordem de serviço, e a ordem vira dinheiro no caixa.',
     array['VENDAS', 'ESTOQUE', 'FINANCEIRO', 'CLIENTES', 'ORCAMENTOS', 'ORDENS'], 79.90, false, 3),
    ('Completo',
     'Os 7 módulos liberados, para quem vende, atende e agenda. O melhor custo por módulo.',
     array['VENDAS', 'ESTOQUE', 'FINANCEIRO', 'CLIENTES', 'ORCAMENTOS', 'ORDENS', 'AGENDA'], 89.90, true, 4)
  ) as v(nome, descricao, modulos, preco, destaque, ordem)
 where not exists (select 1 from public.mensalidade_planos p where p.nome = v.nome);

-- confere antes de valer: cada plano pronto sai mais barato que o montado
do $$
declare
    p record;
begin
    for p in select * from public.mensalidade_planos where nome in ('Loja', 'Beleza', 'Assistência', 'Completo') loop
        assert p.preco < public.dumtech_valor_dos_modulos(p.modulos),
            format('o plano %s nao saiu mais barato que o montado', p.nome);
    end loop;
end;
$$;

commit;

select nome, preco, public.dumtech_valor_dos_modulos(modulos) as montado, destaque
  from public.mensalidade_planos order by ordem;
