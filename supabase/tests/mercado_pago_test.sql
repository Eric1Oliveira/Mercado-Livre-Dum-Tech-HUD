-- =============================================================================
-- Teste da migration 20261105120000: a mensalidade automatica pelo Mercado Pago
-- (travas do vitalicio, miolo sem portao, funcoes do servidor, cadastro com
-- pedido, rotina e vitrine). Roda numa transacao e desfaz tudo no fim.
-- =============================================================================

begin;

-- ===================================================== 1. AS TRAVAS ======
do $$
declare
    v_cli   uuid;
    v_vital uuid;
    r       jsonb;
begin
    insert into public.clientes (nome, email) values ('ZZ Vital MP', 'zz.vital.mp@teste.local') returning id into v_cli;
    select licenca_id into v_vital from public.dumtech_emitir_licenca(v_cli, array['VENDAS']);

    -- trava 1: vitalicia nunca tem assinatura do MP
    begin
        update public.licencas set mp_assinatura = 'abc123def456' where id = v_vital;
        raise exception 'vitalicia ganhou assinatura do MP';
    exception when check_violation then null;
    end;

    -- trava 4: cadastro do vitalicio pedindo para assinar nao cria pedido
    r := public.dumtech_cadastrar_mensal('ZZ Vital MP', 'zz.vital.mp@teste.local', '', '{}', true, '10.9.0.1');
    assert r->>'caso' = 'vitalicio' and r->'pedido' = 'null'::jsonb, 'vitalicio ganhou pedido: ' || r::text;
    assert not exists (select 1 from public.assinatura_pedidos where licenca_id = v_vital), 'pedido do vitalicio';

    -- trava 2: as funcoes do servidor nao encostam nela
    insert into public.assinatura_pedidos (licenca_id, valor) values (v_vital, 10) returning id into v_cli;
    r := public.dumtech_mp_confirmar(v_cli, 'pre123456789', 'authorized');
    assert r->>'erro' = 'tipo', 'confirmou vitalicia: ' || r::text;
    assert (select tipo from public.licencas where id = v_vital) = 'vitalicia';
    assert public.dumtech_mp_pedido(v_cli, repeat('a', 64))->>'ok' = 'false';
    assert not exists (select 1 from public.assinatura_eventos where licenca_id = v_vital), 'evento na vitalicia';
end;
$$;

-- ============================================ 2. CADASTRO E PEDIDO =======
do $$
declare
    r        jsonb;
    v_pedido uuid;
    v_lic    uuid;
    v_hash   text := repeat('b', 64);
begin
    update public.mensalidade_config set preco_base = 49.90, cobranca_automatica = true;
    update public.mensalidade_modulos set preco = 19.90 where papel = 'adicional';

    r := public.dumtech_cadastrar_mensal('ZZ Loja MP', 'zz.loja.mp@teste.local', '11999990000',
                                         array['CLIENTES'], true, '10.9.0.2');
    assert (r->>'ok')::boolean and r->>'caso' = 'nova', 'cadastro: ' || r::text;
    v_pedido := (r->>'pedido')::uuid;
    assert v_pedido is not null, 'cadastro sem pedido: ' || r::text;
    assert (r->>'valor')::numeric = 69.80, 'valor: ' || r::text;
    select licenca_id into v_lic from public.assinatura_pedidos where id = v_pedido;

    -- o segredo entra uma vez so
    assert public.dumtech_mp_segredo(v_pedido, v_hash), 'segredo';
    assert not public.dumtech_mp_segredo(v_pedido, repeat('c', 64)), 'trocou o segredo';
    assert not public.dumtech_mp_segredo(v_pedido, 'curto'), 'hash torto';

    -- o pedido so abre com o segredo certo
    assert public.dumtech_mp_pedido(v_pedido, repeat('c', 64))->>'erro' = 'pedido', 'abriu com segredo errado';
    r := public.dumtech_mp_pedido(v_pedido, v_hash);
    assert (r->>'ok')::boolean and (r->>'valor')::numeric = 69.80 and r->>'email' = 'zz.loja.mp@teste.local'
       and r->>'tipo' = 'teste' and (r->>'expira_em')::date = current_date + 7, 'pedido: ' || r::text;

    -- processando: so um de cada vez
    assert (public.dumtech_mp_processando(v_pedido, true)->>'ok')::boolean;
    assert not (public.dumtech_mp_processando(v_pedido, true)->>'ok')::boolean, 'processou duas vezes';
    assert public.dumtech_mp_pedido(v_pedido, v_hash)->>'erro' = 'pedido', 'abriu pedido em processamento';
    assert (public.dumtech_mp_processando(v_pedido, false)->>'ok')::boolean;
    assert (select situacao from public.assinatura_pedidos where id = v_pedido) = 'aguardando';

    -- confirmar pelo MP: assinatura, modulos, evento automatico
    perform public.dumtech_mp_processando(v_pedido, true);
    r := public.dumtech_mp_confirmar(v_pedido, 'pre123456789', 'authorized', current_date + 7);
    assert (r->>'ok')::boolean and (r->>'mudou')::boolean, 'confirmar: ' || r::text;
    assert (select tipo = 'assinatura' and mp_assinatura = 'pre123456789' and mp_situacao = 'authorized'
              and valor_mensal = 69.80 from public.licencas where id = v_lic), 'licenca depois do MP';
    assert (select situacao = 'confirmado' and mp_assinatura = 'pre123456789' and inicio_cobranca = current_date + 7
              from public.assinatura_pedidos where id = v_pedido), 'pedido depois do MP';
    assert (select detalhe->>'origem' from public.assinatura_eventos where licenca_id = v_lic and tipo = 'confirmou')
           = 'mercado_pago', 'evento sem origem';
    assert (select quem from public.painel_assinatura_eventos where licenca_id = v_lic and tipo = 'confirmou')
           = 'Mercado Pago (automático)', 'quem fez';
    -- o mesmo aviso de novo nao faz nada
    r := public.dumtech_mp_confirmar(v_pedido, 'pre123456789', 'authorized');
    assert (r->>'ok')::boolean and not (r->>'mudou')::boolean, 'confirmou duas vezes: ' || r::text;

    -- quem ja assina pelo MP nao ganha pedido novo (sem cobranca dupla)
    r := public.dumtech_cadastrar_mensal('ZZ Loja MP', 'zz.loja.mp@teste.local', '', '{}', true, '10.9.0.3');
    assert r->>'caso' = 'ja_assina' and r->'pedido' = 'null'::jsonb, 'cobranca dupla: ' || r::text;
    assert (select count(*) from public.assinatura_pedidos where licenca_id = v_lic) = 1, 'pedido a mais';
end;
$$;

-- ============================================ 3. O QUE O MP AVISA =======
do $$
declare
    r     jsonb;
    v_lic uuid;
begin
    select id into v_lic from public.licencas where mp_assinatura = 'pre123456789';

    r := public.dumtech_mp_aplicar('pre123456789', 'falhou', null, 'authorized');
    assert (r->>'ok')::boolean and (r->>'mudou')::boolean, 'falhou: ' || r::text;
    assert (select cobranca_motivo = 'falhou' and expira_em = current_date + 7 from public.licencas where id = v_lic);
    r := public.dumtech_mp_aplicar('pre123456789', 'falhou', null, 'authorized');
    assert not (r->>'mudou')::boolean, 'falhou de novo mandaria outro e-mail';

    r := public.dumtech_mp_aplicar('pre123456789', 'em_dia', null, 'authorized');
    assert (r->>'mudou')::boolean and (select cobranca_motivo is null and expira_em is null from public.licencas where id = v_lic);
    assert not (public.dumtech_mp_aplicar('pre123456789', 'em_dia', null, null)->>'mudou')::boolean, 'em dia duas vezes';

    -- cancelou com data passada: hoje + carencia; depois disso, pagamento nao reabre
    r := public.dumtech_mp_aplicar('pre123456789', 'cancelou', current_date - 3, 'cancelled');
    assert (r->>'mudou')::boolean and (select cobranca_motivo = 'cancelou' and expira_em = current_date + 7
                                         and mp_situacao = 'cancelled' from public.licencas where id = v_lic), 'cancelou';
    assert not (public.dumtech_mp_aplicar('pre123456789', 'em_dia', null, null)->>'mudou')::boolean, 'pagamento reabriu';
    assert not (public.dumtech_mp_aplicar('pre123456789', 'falhou', null, null)->>'mudou')::boolean, 'falha depois do fim';

    -- codigo desconhecido: responde sem erro
    r := public.dumtech_mp_aplicar('naoexiste123', 'em_dia');
    assert r->>'erro' = 'licenca', 'desconhecido: ' || r::text;

    -- a conferencia diaria nao olha assinatura cancelada
    assert not exists (select 1 from public.dumtech_mp_assinaturas() a where a->>'mp' = 'pre123456789');

    -- o aviso fica registrado e o painel ve so os que deram erro
    perform public.dumtech_mp_aviso('parcela', '999', 'em_dia', '');
    perform public.dumtech_mp_aviso('parcela', '998', '', 'licenca nao encontrada');
    assert (select count(*) from public.mp_avisos where recurso in ('998', '999')) = 2;
end;
$$;

-- ================================================== 4. A ROTINA ==========
do $$
declare
    v_cli   uuid;
    v_lic   uuid;
    v_velho uuid;
    n       integer;
begin
    insert into public.clientes (nome, email) values ('ZZ Teste MP', 'zz.teste.mp@teste.local') returning id into v_cli;
    select licenca_id into v_lic from public.dumtech_emitir_licenca(
        v_cli, array['VENDAS'], null, 'teste', current_date + 2, 1, '');
    assert (select count(*) from public.dumtech_mp_lembretes() x where (x->>'licenca')::uuid = v_lic) = 1, 'lembrete';
    assert (select count(*) from public.dumtech_mp_lembretes() x where (x->>'licenca')::uuid = v_lic) = 0,
        'lembrete repetido';

    insert into public.assinatura_pedidos (licenca_id, valor, criado_em)
    values (v_lic, 49.90, now() - interval '8 days') returning id into v_velho;
    n := public.dumtech_mp_limpar_pedidos();
    assert n >= 1 and (select situacao from public.assinatura_pedidos where id = v_velho) = 'descartado', 'limpeza';
end;
$$;

-- ================================================ 5. VITRINE E PORTAO =====
do $$
declare
    r jsonb;
begin
    insert into public.mensalidade_planos (nome, modulos, preco) values ('ZZ Completo', array['VENDAS', 'AGENDA'], 89.90);
    update public.mensalidade_config set cobranca_automatica = false;
    r := public.dumtech_mensalidade_publica();
    assert r->>'automatica' = 'false', 'automatica: ' || r::text;
    assert exists (select 1 from jsonb_array_elements(r->'planos') p
                    where p->>'nome' = 'ZZ Completo' and p->>'assinavel' = 'false'), 'assinavel sem MP';
    update public.mensalidade_config set cobranca_automatica = true;
    r := public.dumtech_mensalidade_publica();
    assert exists (select 1 from jsonb_array_elements(r->'planos') p
                    where p->>'nome' = 'ZZ Completo' and p->>'assinavel' = 'true'), 'assinavel com MP: ' || r::text;

    -- o portao do painel continua (aqui ninguem esta logado)
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    begin
        perform public.dumtech_confirmar_assinatura(gen_random_uuid());
        raise exception 'confirmou sem ser admin';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.dumtech_mp_da_licenca(gen_random_uuid());
        raise exception 'leu o MP sem ser admin';
    exception when insufficient_privilege then null;
    end;
end;
$$;

-- ============================================== 6. PERMISSOES ============
do $$
declare
    v_funcao text;
begin
    foreach v_funcao in array array[
        'public.dumtech_mp_segredo(uuid,text)', 'public.dumtech_mp_pedido(uuid,text)',
        'public.dumtech_mp_processando(uuid,boolean)', 'public.dumtech_mp_confirmar(uuid,text,text,date)',
        'public.dumtech_mp_aplicar(text,text,date,text)', 'public.dumtech_mp_aviso(text,text,text,text)',
        'public.dumtech_mp_assinaturas()', 'public.dumtech_mp_lembretes()', 'public.dumtech_mp_limpar_pedidos()'] loop
        assert not has_function_privilege('anon', v_funcao, 'execute'), 'anon executa ' || v_funcao;
        assert not has_function_privilege('authenticated', v_funcao, 'execute'), 'authenticated executa ' || v_funcao;
        assert has_function_privilege('service_role', v_funcao, 'execute'), 'service_role nao executa ' || v_funcao;
    end loop;
    foreach v_funcao in array array[
        'public.dumtech__confirmar_assinatura(uuid)', 'public.dumtech__cobranca(uuid,text,date)',
        'public.dumtech__ajustar_assinatura(uuid,uuid,text[],numeric,integer,date,text)'] loop
        assert not has_function_privilege('anon', v_funcao, 'execute'), 'anon executa o miolo ' || v_funcao;
        assert not has_function_privilege('authenticated', v_funcao, 'execute'), 'authenticated executa o miolo ' || v_funcao;
        assert not has_function_privilege('service_role', v_funcao, 'execute'), 'service_role executa o miolo ' || v_funcao;
    end loop;
    assert not has_table_privilege('anon', 'public.mp_avisos', 'select'), 'anon le os avisos';
    assert not has_table_privilege('anon', 'public.mensalidade_lembretes', 'select');
end;
$$;

rollback;
