-- ============================================================================
-- O cliente cancela a assinatura sozinho, pelo site (/dumtechhub/assinatura/)
--
-- Cancelar tem de ser tao facil quanto assinar, e pelo mesmo canal (CDC e
-- Decreto 11.034/2022). O caminho:
--   1. a pessoa digita o e-mail da assinatura no site;
--   2. a Edge Function `mensalidade` (rota cancelar) cria um codigo, guarda SO o
--      hash aqui e manda o link por e-mail - e isso que prova que e o dono;
--   3. o link abre a confirmacao (plano, valor e ate quando funciona);
--   4. confirmou: a funcao cancela no Mercado Pago (se for no cartao) e so
--      entao marca aqui. O programa funciona ate o dia da proxima cobrança, ou
--      seja, ate o fim do mes que ja foi pago.
--
-- Tudo aqui e so do servidor (service_role). O site nunca fala direto com o
-- banco nesta tarefa: um e-mail digitado nao pode virar link de ninguem.
-- ============================================================================

create table if not exists public.assinatura_cancelamentos (
    id          uuid primary key default gen_random_uuid(),
    licenca_id  uuid not null references public.licencas(id) on delete cascade,
    codigo_hash text not null unique check (codigo_hash ~ '^[0-9a-f]{64}$'),
    criado_em   timestamptz not null default now(),
    expira_em   timestamptz not null,
    usado_em    timestamptz,
    motivo      text not null default '' check (length(motivo) <= 500)
);
comment on table public.assinatura_cancelamentos is
    'Os links de cancelamento pedidos pelo site (so o hash do codigo) e o motivo de quem cancelou.';
create index if not exists idx_assinatura_cancelamentos_licenca on public.assinatura_cancelamentos (licenca_id);

alter table public.assinatura_cancelamentos enable row level security;
revoke all on public.assinatura_cancelamentos from public, anon, authenticated;
grant select on public.assinatura_cancelamentos to authenticated;
drop policy if exists admin_le on public.assinatura_cancelamentos;
create policy admin_le on public.assinatura_cancelamentos for select to authenticated using (public.dumtech_e_admin());

-- ------------------------------------------------------------ 1. o pedido ---
-- O e-mail vira um link. Sem assinatura para este e-mail: ok sem enviar (o site
-- responde igual nos dois casos - ninguem descobre quem e cliente).
create or replace function public.dumtech_cancelar_pedir(p_email text, p_hash text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_email   text := lower(btrim(coalesce(p_email, '')));
    v_licenca public.licencas;
    v_cliente public.clientes;
begin
    if p_hash !~ '^[0-9a-f]{64}$' or v_email = '' then
        return jsonb_build_object('ok', false, 'erro', 'pedido');
    end if;
    if not public.dumtech_dentro_do_limite('cancelar_email', v_email, 3, interval '1 hour') then
        return jsonb_build_object('ok', false, 'erro', 'muitas_tentativas',
            'mensagem', 'Já mandamos o link para este e-mail há pouco. Confira a caixa de entrada (e o spam) ou espere alguns minutos.');
    end if;

    select l.* into v_licenca
      from public.licencas l
      join public.clientes c on c.id = l.cliente_id
     where lower(c.email) = v_email
       and l.tipo in ('assinatura', 'teste')
       and coalesce(l.cobranca_motivo, '') <> 'cancelou'
       and coalesce(l.mp_situacao, '') <> 'cancelled'
     order by (l.tipo = 'assinatura') desc, l.criado_em desc
     limit 1;
    if not found then
        return jsonb_build_object('ok', true, 'enviar', false);
    end if;
    select * into v_cliente from public.clientes where id = v_licenca.cliente_id;

    delete from public.assinatura_cancelamentos where criado_em < now() - interval '90 days' and usado_em is null;
    insert into public.assinatura_cancelamentos (licenca_id, codigo_hash, expira_em)
    values (v_licenca.id, p_hash, now() + interval '24 hours');

    return jsonb_build_object('ok', true, 'enviar', true, 'nome', v_cliente.nome, 'email', v_cliente.email);
end;
$$;

-- ---------------------------------------------------------- 2. a conferencia
-- O que a pagina mostra antes de confirmar. `ate_padrao`: ate quando funciona
-- se o Mercado Pago nao disser a data da proxima cobranca (teste: o fim do
-- teste; mensalidade sem cartao: a data que ja existe, ou a carencia).
create or replace function public.dumtech_cancelar_ver(p_hash text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_pedido  public.assinatura_cancelamentos;
    v_licenca public.licencas;
    v_cliente public.clientes;
    v_plano   text;
    v_dias    integer;
begin
    select * into v_pedido from public.assinatura_cancelamentos where codigo_hash = coalesce(p_hash, '');
    if not found then
        return jsonb_build_object('ok', false, 'erro', 'invalido',
            'mensagem', 'Este link não é válido. Peça um novo na página de cancelamento.');
    end if;
    if v_pedido.usado_em is not null then
        return jsonb_build_object('ok', false, 'erro', 'usado',
            'mensagem', 'Este link já foi usado: a sua assinatura já está cancelada.');
    end if;
    if v_pedido.expira_em < now() then
        return jsonb_build_object('ok', false, 'erro', 'vencido',
            'mensagem', 'Este link venceu (ele vale por 24 horas). Peça um novo na página de cancelamento.');
    end if;

    select * into v_licenca from public.licencas where id = v_pedido.licenca_id;
    select * into v_cliente from public.clientes where id = v_licenca.cliente_id;
    select nome into v_plano from public.mensalidade_planos where id = v_licenca.plano_id;
    select dias_carencia into v_dias from public.mensalidade_config where id;

    return jsonb_build_object(
        'ok', true,
        'licenca', v_licenca.id,
        'nome', v_cliente.nome,
        'email', v_cliente.email,
        'tipo', v_licenca.tipo,
        'plano', coalesce(v_plano, ''),
        'modulos', to_jsonb(public.dumtech_modulos_da_licenca(v_licenca.id)),
        'valor', v_licenca.valor_mensal,
        'mp_assinatura', v_licenca.mp_assinatura,
        'mp_situacao', v_licenca.mp_situacao,
        'ja_cancelada', coalesce(v_licenca.cobranca_motivo, '') = 'cancelou'
                        or coalesce(v_licenca.mp_situacao, '') = 'cancelled',
        'ate_padrao', case when v_licenca.tipo = 'teste' then v_licenca.expira_em::date
                           else coalesce(v_licenca.expira_em::date, current_date + coalesce(v_dias, 7)) end);
end;
$$;

-- ----------------------------------------------------------- 3. a conclusao -
-- Chamada DEPOIS de a Edge Function cancelar no Mercado Pago (quando e no
-- cartao). Marca o link como usado, guarda o motivo e encerra a licenca na data
-- certa. O aviso do Mercado Pago que chega depois encontra 'cancelou' e nao
-- repete nada (dumtech_mp_aplicar).
create or replace function public.dumtech_cancelar_concluir(p_hash text, p_motivo text, p_ate date)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_pedido  public.assinatura_cancelamentos;
    v_licenca public.licencas;
    v_motivo  text := left(btrim(coalesce(p_motivo, '')), 500);
    v_ate     date;
    r         jsonb;
begin
    select * into v_pedido from public.assinatura_cancelamentos
     where codigo_hash = coalesce(p_hash, '') for update;
    if not found or v_pedido.usado_em is not null or v_pedido.expira_em < now() then
        return jsonb_build_object('ok', false, 'erro', 'pedido',
            'mensagem', 'Este link não vale mais. Peça um novo na página de cancelamento.');
    end if;
    update public.assinatura_cancelamentos set usado_em = now(), motivo = v_motivo where id = v_pedido.id;

    select * into v_licenca from public.licencas where id = v_pedido.licenca_id for update;
    if v_licenca.mp_assinatura is not null then
        update public.licencas set mp_situacao = 'cancelled' where id = v_licenca.id;
    end if;

    if v_licenca.tipo = 'assinatura' then
        if coalesce(v_licenca.cobranca_motivo, '') <> 'cancelou' then
            v_ate := case when p_ate >= current_date then p_ate end;
            r := public.dumtech__cobranca(v_licenca.id, 'cancelou', v_ate);
            if not coalesce((r->>'ok')::boolean, false) then
                raise exception 'cancelar: %', coalesce(r->>'mensagem', 'falhou');
            end if;
        end if;
        -- o motivo vai no proprio evento "Assinatura cancelada" (o painel mostra)
        update public.assinatura_eventos
           set detalhe = detalhe || jsonb_build_object('pelo', 'cliente')
                                 || case when v_motivo <> '' then jsonb_build_object('motivo', v_motivo) else '{}'::jsonb end
         where id = (select max(id) from public.assinatura_eventos
                      where licenca_id = v_licenca.id and tipo = 'cancelou');
    else
        -- teste gratis: nada a encerrar, ele acaba sozinho; so a cobranca futura
        -- (se havia cartao) ja foi cancelada no Mercado Pago
        perform public.dumtech_registrar_evento(v_licenca.id, 'cancelou',
            jsonb_build_object('ate', v_licenca.expira_em, 'pelo', 'cliente')
            || case when v_motivo <> '' then jsonb_build_object('motivo', v_motivo) else '{}'::jsonb end);
    end if;

    select * into v_licenca from public.licencas where id = v_licenca.id;
    return jsonb_build_object('ok', true, 'licenca', v_licenca.id,
        'nome', (select nome from public.clientes where id = v_licenca.cliente_id),
        'email', (select email from public.clientes where id = v_licenca.cliente_id),
        'ate', v_licenca.expira_em::date);
end;
$$;

-- ------------------------------------------------------------- permissoes ---
do $$
declare
    v_funcao text;
begin
    foreach v_funcao in array array[
        'public.dumtech_cancelar_pedir(text, text)',
        'public.dumtech_cancelar_ver(text)',
        'public.dumtech_cancelar_concluir(text, text, date)'] loop
        execute format('revoke execute on function %s from public, anon, authenticated', v_funcao);
        execute format('grant execute on function %s to service_role', v_funcao);
    end loop;
end;
$$;

notify pgrst, 'reload schema';
