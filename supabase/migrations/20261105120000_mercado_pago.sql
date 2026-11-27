-- =============================================================================
-- Mensalidade automatica pelo Mercado Pago. Desenho:
-- docs/superpowers/specs/2026-11-04-mercado-pago-design.md
--
-- O QUE ENTRA
--   1. A licenca e o pedido guardam a assinatura do MP; o pedido guarda o
--      segredo que o site recebe e a data da primeira cobranca.
--   2. Uma chave geral (`cobranca_automatica`): ligada, todo plano e toda
--      combinacao se assinam no site, com cartao. Desligada, fica como antes.
--   3. O MIOLO das acoes do painel (confirmar, cobranca, ajustar) sem o portao.
--      O painel continua chamando as funcoes de sempre (portao + miolo); o
--      servidor chama o miolo pelas funcoes dumtech_mp_*, so de service_role.
--   4. O historico diz "Mercado Pago (automatico)" no que o servidor fez.
--   5. Os avisos do MP (registro e erros para o painel) e os lembretes do teste.
--   6. O cadastro devolve o pedido e reconhece quem ja assina (sem cobranca dupla).
--
-- O QUE NAO MUDA
--   Licenca vitalicia: uma regra do banco proibe assinatura do MP nela, e toda
--   funcao daqui a recusa. O checkout avulso antigo e o Hub.
-- =============================================================================

-- ====================================================== 1. COLUNAS =======
alter table public.licencas add column if not exists mp_assinatura text;
alter table public.licencas add column if not exists mp_situacao text;
create unique index if not exists idx_licencas_mp_assinatura
    on public.licencas (mp_assinatura) where mp_assinatura is not null;
alter table public.licencas drop constraint if exists licencas_mp_vitalicia_check;
alter table public.licencas add constraint licencas_mp_vitalicia_check
    check (tipo <> 'vitalicia' or mp_assinatura is null);
alter table public.licencas drop constraint if exists licencas_mp_formato_check;
alter table public.licencas add constraint licencas_mp_formato_check
    check (mp_assinatura is null or mp_assinatura ~ '^[A-Za-z0-9_-]{6,64}$');
comment on column public.licencas.mp_assinatura is
    'Mercado Pago: o codigo da assinatura (preapproval). Nunca em licenca vitalicia.';
comment on column public.licencas.mp_situacao is
    'Mercado Pago: a ultima situacao lida da assinatura (authorized, paused, cancelled...).';

alter table public.assinatura_pedidos add column if not exists segredo_hash text not null default '';
alter table public.assinatura_pedidos add column if not exists mp_assinatura text;
alter table public.assinatura_pedidos add column if not exists inicio_cobranca date;
alter table public.assinatura_pedidos drop constraint if exists assinatura_pedidos_situacao_check;
alter table public.assinatura_pedidos add constraint assinatura_pedidos_situacao_check
    check (situacao in ('aguardando', 'processando', 'confirmado', 'descartado'));

alter table public.mensalidade_config add column if not exists cobranca_automatica boolean not null default false;
comment on column public.mensalidade_config.cobranca_automatica is
    'Ligada: o site vende qualquer plano com cartao pelo Mercado Pago, e o servidor confirma sozinho.';

-- ====================================================== 2. TABELAS =======
create table if not exists public.mp_avisos (
    id          bigint generated always as identity primary key,
    tipo        text not null check (length(tipo) <= 60),
    recurso     text not null default '' check (length(recurso) <= 80),
    recebido_em timestamptz not null default now(),
    resultado   text not null default '' check (length(resultado) <= 200),
    erro        text not null default '' check (length(erro) <= 500)
);
comment on table public.mp_avisos is
    'Cada aviso do Mercado Pago (webhook e conferencia diaria) e o que o servidor fez com ele.';
create index if not exists idx_mp_avisos_recebido on public.mp_avisos (recebido_em desc);

create table if not exists public.mensalidade_lembretes (
    licenca_id uuid not null references public.licencas(id) on delete cascade,
    tipo       text not null check (tipo in ('teste_2d', 'teste_fim')),
    enviado_em timestamptz not null default now(),
    primary key (licenca_id, tipo)
);
comment on table public.mensalidade_lembretes is
    'Os lembretes do fim do teste ja mandados (um de cada por licenca).';

alter table public.mp_avisos enable row level security;
alter table public.mensalidade_lembretes enable row level security;
revoke all on public.mp_avisos, public.mensalidade_lembretes from public, anon, authenticated;
grant select on public.mp_avisos to authenticated;
drop policy if exists admin_le on public.mp_avisos;
create policy admin_le on public.mp_avisos for select to authenticated using (public.dumtech_e_admin());

-- ================================================= 3. QUEM FEZ ============
-- O servidor marca a origem na transacao (set_config local); so rotula o
-- historico, nao da permissao a nada.
create or replace function public.dumtech_registrar_evento(p_licenca uuid, p_tipo text, p_detalhe jsonb default '{}')
returns void language sql security definer set search_path = ''
as $$
    insert into public.assinatura_eventos (licenca_id, tipo, detalhe, admin_id)
    values (p_licenca, p_tipo,
            coalesce(jsonb_strip_nulls(coalesce(p_detalhe, '{}'::jsonb)
                     || jsonb_build_object('origem', nullif(current_setting('dumtech.origem', true), ''))),
                     '{}'::jsonb),
            public.dumtech_admin_id());
$$;

create or replace view public.painel_assinatura_eventos with (security_invoker = true) as
select e.id, e.licenca_id, e.tipo, e.detalhe, e.admin_id, e.criado_em,
       coalesce(nullif(a.nome, ''),
                case when e.detalhe->>'origem' = 'mercado_pago' then 'Mercado Pago (automático)'
                     when e.admin_id is null then 'Site' else 'DumTech' end) as quem
  from public.assinatura_eventos e
  left join public.administradores a on a.user_id = e.admin_id
 order by e.id desc;

-- ===================================================== 4. O MIOLO ========
-- Os corpos de 20261104120000 sem o portao. Confirmar aceita tambem o pedido
-- "processando" (o site ja mandou o cartao ao MP).
create or replace function public.dumtech__confirmar_assinatura(p_pedido uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_pedido  public.assinatura_pedidos;
    v_licenca public.licencas;
    v_cliente public.clientes;
    v_codigos text[];
    v_mudanca boolean;
    v_plano   text;
begin
    select * into v_pedido from public.assinatura_pedidos where id = p_pedido for update;
    if not found or v_pedido.situacao not in ('aguardando', 'processando') then
        return jsonb_build_object('ok', false, 'erro', 'pedido',
                                  'mensagem', 'Este pedido já foi resolvido ou não existe mais.');
    end if;
    select * into v_licenca from public.licencas where id = v_pedido.licenca_id for update;
    if v_licenca.tipo = 'vitalicia' then
        return jsonb_build_object('ok', false, 'erro', 'tipo',
                                  'mensagem', 'Licença vitalícia não vira mensalidade.');
    end if;

    v_mudanca := v_licenca.tipo = 'assinatura';
    v_codigos := case when cardinality(v_pedido.modulos) > 0 then v_pedido.modulos
                      else public.dumtech_plano_base() || public.dumtech_adicionais_validos(v_pedido.adicionais) end;
    select nome into v_plano from public.mensalidade_planos where id = v_pedido.plano_id;

    update public.licencas
       set tipo = 'assinatura', expira_em = null, cobranca_motivo = null, cobranca_desde = null,
           assinatura_desde = case when v_mudanca then coalesce(assinatura_desde, current_date)
                                   else current_date end,
           plano_id = v_pedido.plano_id, valor_mensal = v_pedido.valor
     where id = v_licenca.id;
    perform public.dumtech_trocar_modulos(v_licenca.id, v_codigos);

    update public.assinatura_pedidos set situacao = 'confirmado', resolvido_em = now() where id = v_pedido.id;
    update public.assinatura_pedidos set situacao = 'descartado', resolvido_em = now()
     where licenca_id = v_licenca.id and situacao = 'aguardando';
    perform public.dumtech_registrar_evento(v_licenca.id, 'confirmou', jsonb_build_object(
        'plano', v_plano, 'modulos', v_codigos, 'valor', v_pedido.valor, 'cupom', nullif(v_pedido.cupom, ''),
        'mudanca', v_mudanca));

    select * into v_cliente from public.clientes where id = v_licenca.cliente_id;
    return jsonb_build_object(
        'ok', true, 'licenca', v_licenca.id, 'nome', v_cliente.nome, 'email', v_cliente.email,
        'telefone', v_cliente.telefone, 'chave', v_licenca.chave, 'plano', v_plano, 'modulos', to_jsonb(v_codigos),
        'adicionais', to_jsonb(public.dumtech_adicionais_validos(v_codigos)),
        'valor', v_pedido.valor, 'mudanca', v_mudanca);
end;
$$;

create or replace function public.dumtech__cobranca(p_licenca uuid, p_acao text, p_ate date default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_licenca public.licencas;
    v_cliente public.clientes;
    v_dias    integer;
begin
    select * into v_licenca from public.licencas where id = p_licenca for update;
    if not found then
        return jsonb_build_object('ok', false, 'erro', 'licenca', 'mensagem', 'Licença não encontrada.');
    end if;
    if v_licenca.tipo <> 'assinatura' then
        return jsonb_build_object('ok', false, 'erro', 'tipo',
                                  'mensagem', 'Só dá para marcar cobrança em licença de mensalidade.');
    end if;
    select dias_carencia into v_dias from public.mensalidade_config where id;

    if p_acao = 'falhou' then
        update public.licencas
           set expira_em = case when cobranca_motivo = 'falhou' and expira_em is not null
                                then expira_em else current_date + v_dias end,
               cobranca_desde = case when cobranca_motivo = 'falhou' and cobranca_desde is not null
                                     then cobranca_desde else current_date end,
               cobranca_motivo = 'falhou'
         where id = p_licenca;
    elsif p_acao = 'em_dia' then
        update public.licencas
           set expira_em = null, cobranca_motivo = null, cobranca_desde = null
         where id = p_licenca;
    elsif p_acao = 'cancelou' then
        if p_ate is not null and p_ate < current_date then
            return jsonb_build_object('ok', false, 'erro', 'data',
                                      'mensagem', 'A data de encerramento não pode ficar no passado.');
        end if;
        update public.licencas
           set expira_em = coalesce(p_ate, current_date + v_dias), cobranca_motivo = 'cancelou',
               cobranca_desde = current_date
         where id = p_licenca;
    else
        return jsonb_build_object('ok', false, 'erro', 'acao', 'mensagem', 'Ação desconhecida.');
    end if;

    select * into v_licenca from public.licencas where id = p_licenca;
    perform public.dumtech_registrar_evento(p_licenca, p_acao, jsonb_build_object('ate', v_licenca.expira_em));
    select * into v_cliente from public.clientes where id = v_licenca.cliente_id;
    return jsonb_build_object('ok', true, 'acao', p_acao, 'licenca', p_licenca, 'nome', v_cliente.nome,
                              'email', v_cliente.email, 'telefone', v_cliente.telefone,
                              'ate', v_licenca.expira_em);
end;
$$;

create or replace function public.dumtech__ajustar_assinatura(
    p_licenca      uuid,
    p_plano        uuid    default null,
    p_modulos      text[]  default null,
    p_valor        numeric default null,
    p_computadores integer default null,
    p_ate          date    default null,
    p_observacoes  text    default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_licenca public.licencas;
    v_cliente public.clientes;
    v_plano   public.mensalidade_planos;
    v_antes   text[];
    v_modulos text[];
    v_usados  integer;
    v_mudou   jsonb := '{}'::jsonb;
begin
    select * into v_licenca from public.licencas where id = p_licenca for update;
    if not found or v_licenca.tipo not in ('assinatura', 'teste') then
        return jsonb_build_object('ok', false, 'erro', 'tipo',
                                  'mensagem', 'Só dá para ajustar licença de mensalidade.');
    end if;
    v_antes := public.dumtech_modulos_da_licenca(p_licenca);

    if p_plano is not null then
        select * into v_plano from public.mensalidade_planos where id = p_plano;
        if not found then
            return jsonb_build_object('ok', false, 'erro', 'plano', 'mensagem', 'Plano não encontrado.');
        end if;
        v_modulos := v_plano.modulos;
    elsif p_modulos is not null then
        v_modulos := public.dumtech_modulos_validos(p_modulos);
        if cardinality(v_modulos) = 0 then
            return jsonb_build_object('ok', false, 'erro', 'modulos', 'mensagem', 'Escolha ao menos um módulo.');
        end if;
    end if;

    if p_valor is not null and p_valor < 0 then
        return jsonb_build_object('ok', false, 'erro', 'valor', 'mensagem', 'O valor não pode ser negativo.');
    end if;
    if p_computadores is not null then
        select count(*) into v_usados from public.ativacoes where licenca_id = p_licenca;
        if p_computadores > 50 or p_computadores < 1 then
            return jsonb_build_object('ok', false, 'erro', 'computadores', 'mensagem', 'Escolha de 1 a 50 computadores.');
        end if;
        if p_computadores < v_usados then
            return jsonb_build_object('ok', false, 'erro', 'computadores',
                'mensagem', format('Esta chave está em uso em %s computadores. Para diminuir, libere um deles na tela Acessos.', v_usados));
        end if;
    end if;
    if p_ate is not null then
        if v_licenca.expira_em is null then
            return jsonb_build_object('ok', false, 'erro', 'data',
                'mensagem', 'Esta assinatura está em dia e não tem data. Para dar um prazo, use Cobrança falhou ou Cancelou.');
        end if;
        if p_ate < current_date then
            return jsonb_build_object('ok', false, 'erro', 'data', 'mensagem', 'A data não pode ficar no passado.');
        end if;
    end if;

    if v_modulos is not null then
        perform public.dumtech_trocar_modulos(p_licenca, v_modulos);
        update public.licencas set plano_id = v_plano.id where id = p_licenca;
        if v_antes is distinct from public.dumtech_modulos_da_licenca(p_licenca)
           or v_licenca.plano_id is distinct from v_plano.id then
            v_mudou := v_mudou || jsonb_build_object(
                'modulos', jsonb_build_object('de', to_jsonb(v_antes), 'para', to_jsonb(public.dumtech_modulos_da_licenca(p_licenca))),
                'plano', v_plano.nome);
        end if;
    end if;
    if p_valor is not null and v_licenca.valor_mensal is distinct from p_valor then
        update public.licencas set valor_mensal = p_valor where id = p_licenca;
        v_mudou := v_mudou || jsonb_build_object('valor', jsonb_build_object('de', v_licenca.valor_mensal, 'para', p_valor));
    end if;
    if p_computadores is not null and v_licenca.max_computadores <> p_computadores then
        update public.licencas set max_computadores = p_computadores where id = p_licenca;
        v_mudou := v_mudou || jsonb_build_object('computadores',
            jsonb_build_object('de', v_licenca.max_computadores, 'para', p_computadores));
    end if;
    if p_ate is not null and v_licenca.expira_em is distinct from p_ate then
        update public.licencas set expira_em = p_ate where id = p_licenca;
        v_mudou := v_mudou || jsonb_build_object('ate', jsonb_build_object('de', v_licenca.expira_em, 'para', p_ate));
    end if;
    if p_observacoes is not null and v_licenca.observacoes is distinct from left(p_observacoes, 2000) then
        update public.licencas set observacoes = left(p_observacoes, 2000) where id = p_licenca;
        v_mudou := v_mudou || jsonb_build_object('anotacoes', true);
    end if;

    if v_mudou <> '{}'::jsonb then
        perform public.dumtech_registrar_evento(p_licenca, 'ajustou', v_mudou);
    end if;
    select * into v_licenca from public.licencas where id = p_licenca;
    select * into v_cliente from public.clientes where id = v_licenca.cliente_id;
    return jsonb_build_object(
        'ok', true, 'mudou', v_mudou, 'nome', v_cliente.nome, 'email', v_cliente.email,
        'telefone', v_cliente.telefone, 'chave', v_licenca.chave, 'tipo', v_licenca.tipo,
        'plano', v_plano.nome, 'modulos', to_jsonb(public.dumtech_modulos_da_licenca(p_licenca)),
        'adicionais', to_jsonb(public.dumtech_adicionais_validos(public.dumtech_modulos_da_licenca(p_licenca))),
        'valor', v_licenca.valor_mensal, 'computadores', v_licenca.max_computadores, 'ate', v_licenca.expira_em);
end;
$$;

-- o painel: portao + miolo (mesmas assinaturas, mesmos grants)
create or replace function public.dumtech_confirmar_assinatura(p_pedido uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
    perform public.dumtech_painel_portao();
    return public.dumtech__confirmar_assinatura(p_pedido);
end;
$$;

create or replace function public.dumtech_cobranca(p_licenca uuid, p_acao text, p_ate date default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
    perform public.dumtech_painel_portao();
    return public.dumtech__cobranca(p_licenca, p_acao, p_ate);
end;
$$;

create or replace function public.dumtech_ajustar_assinatura(
    p_licenca      uuid,
    p_plano        uuid    default null,
    p_modulos      text[]  default null,
    p_valor        numeric default null,
    p_computadores integer default null,
    p_ate          date    default null,
    p_observacoes  text    default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
    perform public.dumtech_painel_portao();
    return public.dumtech__ajustar_assinatura(p_licenca, p_plano, p_modulos, p_valor, p_computadores, p_ate, p_observacoes);
end;
$$;

-- ================================================== 5. VITRINE ===========
/** O plano como a vitrine mostra. Assinavel: cobranca automatica ligada, ou o link de antes. */
create or replace function public.dumtech_plano_json(p public.mensalidade_planos)
returns jsonb language sql stable set search_path = ''
as $$
    select jsonb_build_object(
        'id', p.id, 'nome', p.nome, 'descricao', p.descricao, 'modulos', to_jsonb(p.modulos),
        'destaque', p.destaque,
        'preco', case when promo then p.promo_preco else p.preco end,
        'preco_cheio', case when promo then p.preco end,
        'promo_rotulo', case when promo then nullif(p.promo_rotulo, '') end,
        'promo_ate', case when promo then p.promo_ate end,
        'assinavel', automatica or (case when promo then p.promo_link else p.link end) <> '')
      from (select public.dumtech_promo_vigente(p.promo_preco, p.promo_ate) as promo,
                   coalesce((select c.cobranca_automatica from public.mensalidade_config c where c.id), false)
                       as automatica) v;
$$;

create or replace function public.dumtech_mensalidade_publica()
returns jsonb language sql stable security definer set search_path = ''
as $$
    select jsonb_build_object(
        'ok', true,
        'preco_base', c.preco_base,
        'dias_teste', c.dias_teste,
        'computadores', c.computadores,
        'automatica', c.cobranca_automatica,
        'base', to_jsonb(public.dumtech_plano_base()),
        'adicionais', coalesce((
            select jsonb_agg(jsonb_build_object('codigo', m.codigo, 'preco', m.preco) order by m.ordem, m.codigo)
              from public.mensalidade_modulos m where m.papel = 'adicional' and m.a_venda), '[]'::jsonb),
        'planos', coalesce((
            select jsonb_agg(public.dumtech_plano_json(p) order by p.ordem, p.criado_em)
              from public.mensalidade_planos p where p.ativo and p.visivel), '[]'::jsonb),
        'combinacoes', coalesce((
            select jsonb_agg(k.chave order by k.chave)
              from public.mensalidade_combinacoes k where k.link <> ''), '[]'::jsonb),
        'conteudo', coalesce((select l.conteudo from public.landing_conteudo l where l.id = 'publicado'), '{}'::jsonb),
        'aviso', (
            select jsonb_build_object('id', a.id, 'texto', a.texto, 'link', a.link, 'tom', a.tom)
              from public.landing_avisos a
             where a.ativo and a.inicio <= current_date and (a.fim is null or a.fim >= current_date)
             order by a.criado_em desc
             limit 1))
      from public.mensalidade_config c where c.id;
$$;

-- ================================================== 6. O CADASTRO ========
-- O corpo de 20261104120000 + o pedido na resposta (para o segredo e o
-- cartao) + quem ja assina pelo MP nao ganha pedido novo.
create or replace function public.dumtech_cadastrar_mensal(
    p_nome       text,
    p_email      text,
    p_telefone   text    default '',
    p_adicionais text[]  default '{}',
    p_assinar    boolean default false,
    p_ip         text    default '',
    p_plano      uuid    default null,
    p_cupom      text    default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_nome       text := left(btrim(coalesce(p_nome, '')), 120);
    v_email      text := lower(left(btrim(coalesce(p_email, '')), 160));
    v_telefone   text := left(regexp_replace(coalesce(p_telefone, ''), '[^0-9]', '', 'g'), 20);
    v_assinar    boolean := coalesce(p_assinar, false);
    v_config     public.mensalidade_config;
    v_cliente    public.clientes;
    v_licenca    public.licencas;
    v_plano      public.mensalidade_planos;
    v_cupom      public.mensalidade_cupons;
    v_id         uuid;
    v_pedido     uuid;
    v_caso       text;
    v_adicionais text[] := '{}';
    v_modulos    text[] := '{}';
    v_link       text := '';
    v_valor      numeric;
    v_promo      boolean;
begin
    if not public.dumtech_dentro_do_limite('mensal_ip', coalesce(nullif(btrim(p_ip), ''), 'sem-ip'),
                                           5, interval '1 hour') then
        return jsonb_build_object('ok', false, 'erro', 'muitas_tentativas',
            'mensagem', 'Recebemos muitos cadastros seguidos daqui. Espere alguns minutos e tente de novo.');
    end if;
    if v_nome = '' then
        return jsonb_build_object('ok', false, 'erro', 'nome',
            'mensagem', 'Conte para a gente o seu nome ou o da sua empresa.');
    end if;
    if not public.dumtech_email_valido(v_email) then
        return jsonb_build_object('ok', false, 'erro', 'email_invalido',
            'mensagem', 'Confira o e-mail digitado: é por ele que a sua chave chega.');
    end if;

    if v_assinar and coalesce(btrim(p_cupom), '') <> '' then
        v_cupom := public.dumtech_cupom_vigente(p_cupom);
        if v_cupom.codigo is null then
            return jsonb_build_object('ok', false, 'erro', 'cupom',
                'mensagem', 'Não encontramos esse cupom, ou ele não vale mais. Confira o código.');
        end if;
        select * into v_plano from public.mensalidade_planos where id = v_cupom.plano_id;
    elsif v_assinar and p_plano is not null then
        select * into v_plano from public.mensalidade_planos where id = p_plano and ativo and visivel;
        if not found then
            return jsonb_build_object('ok', false, 'erro', 'plano',
                'mensagem', 'Esse plano não está mais disponível. Escolha outro, por favor.');
        end if;
    end if;

    select * into v_config from public.mensalidade_config where id;

    select * into v_cliente from public.clientes where lower(email) = v_email;
    if not found then
        insert into public.clientes (nome, email, telefone, origem)
        values (v_nome, v_email, v_telefone, 'venda')
        returning * into v_cliente;
    elsif v_cliente.telefone = '' and v_telefone <> '' then
        update public.clientes set telefone = v_telefone where id = v_cliente.id;
    end if;

    select * into v_licenca from public.licencas l
     where l.cliente_id = v_cliente.id and l.status <> 'cancelada'
     order by (l.tipo = 'vitalicia') desc, l.criado_em desc
     limit 1;

    if found and v_licenca.tipo = 'vitalicia' then
        v_caso := 'vitalicio';
    elsif found and v_licenca.mp_assinatura is not null
          and coalesce(v_licenca.mp_situacao, '') in ('authorized', 'paused', 'pending') then
        -- ja assina pelo MP: pedido novo seria cobranca dupla
        v_caso := 'ja_assina';
    elsif found then
        v_caso := 'ja_tem';
    else
        select e.licenca_id into v_id
          from public.dumtech_emitir_licenca(
                   v_cliente.id,
                   public.dumtech_plano_base() || public.dumtech_plano_adicionais(),
                   null, 'teste', current_date + v_config.dias_teste, v_config.computadores,
                   'Teste do plano mensal pelo site') e;
        select * into v_licenca from public.licencas where id = v_id;
        v_caso := 'nova';
        perform public.dumtech_registrar_evento(v_id, 'teste', jsonb_build_object('ate', v_licenca.expira_em));
    end if;

    if v_assinar then
        if v_plano.id is not null then
            v_promo := public.dumtech_promo_vigente(v_plano.promo_preco, v_plano.promo_ate);
            v_modulos := v_plano.modulos;
            v_adicionais := public.dumtech_adicionais_validos(v_plano.modulos);
            v_valor := case when v_promo then v_plano.promo_preco else v_plano.preco end;
            v_link := case when v_promo then v_plano.promo_link else v_plano.link end;
        else
            select coalesce(array_agg(m.codigo order by m.ordem, m.codigo), '{}'::text[]) into v_adicionais
              from public.mensalidade_modulos m
             where m.papel = 'adicional' and m.a_venda
               and m.codigo = any(public.dumtech_adicionais_validos(p_adicionais));
            v_modulos := public.dumtech_plano_base() || v_adicionais;
            v_valor := public.dumtech_valor_dos_modulos(v_modulos);
            v_link := coalesce((select k.link from public.mensalidade_combinacoes k
                                 where k.chave = public.dumtech_chave_combinacao(v_adicionais)), '');
        end if;
    end if;

    if v_assinar and v_caso not in ('vitalicio', 'ja_assina') then
        update public.assinatura_pedidos
           set situacao = 'descartado', resolvido_em = now()
         where licenca_id = v_licenca.id and situacao = 'aguardando';
        insert into public.assinatura_pedidos (licenca_id, adicionais, modulos, plano_id, cupom, valor, link)
        values (v_licenca.id, v_adicionais, v_modulos, v_plano.id, coalesce(v_cupom.codigo, ''), v_valor, v_link)
        returning id into v_pedido;
        perform public.dumtech_registrar_evento(v_licenca.id, 'pediu', jsonb_build_object(
            'plano', v_plano.nome, 'modulos', v_modulos, 'valor', v_valor, 'cupom', v_cupom.codigo));
    end if;

    return jsonb_build_object(
        'ok', true,
        'caso', v_caso,
        'nome', v_cliente.nome,
        'email', v_cliente.email,
        'chave', case when v_caso = 'vitalicio' then null else v_licenca.chave end,
        'tipo', v_licenca.tipo,
        'ate', case when v_caso = 'vitalicio' then null else v_licenca.expira_em end,
        'dias_teste', v_config.dias_teste,
        'assinar', v_assinar,
        'plano', v_plano.nome,
        'modulos', to_jsonb(v_modulos),
        'adicionais', to_jsonb(v_adicionais),
        'valor', v_valor,
        'link', v_link,
        'pedido', v_pedido,
        'automatica', v_config.cobranca_automatica);
end;
$$;

-- ======================================= 7. O SERVIDOR (service_role) =====
/** O hash do segredo que o site recebeu. Entra uma vez so. */
create or replace function public.dumtech_mp_segredo(p_pedido uuid, p_hash text)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
    if coalesce(p_hash, '') !~ '^[0-9a-f]{64}$' then
        return false;
    end if;
    update public.assinatura_pedidos set segredo_hash = p_hash
     where id = p_pedido and segredo_hash = '' and situacao = 'aguardando';
    return found;
end;
$$;

/** O pedido que o site quer pagar, aberto so com o segredo. */
create or replace function public.dumtech_mp_pedido(p_pedido uuid, p_hash text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_pedido  public.assinatura_pedidos;
    v_licenca public.licencas;
    v_cliente public.clientes;
    v_recusa  jsonb := jsonb_build_object('ok', false, 'erro', 'pedido',
        'mensagem', 'Este pedido não vale mais. Volte ao plano e clique em Assinar de novo.');
begin
    if not public.dumtech_dentro_do_limite('mp_pedido', coalesce(p_pedido::text, 'nenhum'), 20, interval '1 hour') then
        return jsonb_build_object('ok', false, 'erro', 'muitas_tentativas',
            'mensagem', 'Foram muitas tentativas seguidas. Espere alguns minutos e tente de novo.');
    end if;
    select * into v_pedido from public.assinatura_pedidos where id = p_pedido;
    if not found or v_pedido.segredo_hash = '' or v_pedido.segredo_hash <> coalesce(p_hash, '')
       or v_pedido.situacao <> 'aguardando' then
        return v_recusa;
    end if;
    select * into v_licenca from public.licencas where id = v_pedido.licenca_id;
    if v_licenca.tipo = 'vitalicia' then
        return v_recusa;
    end if;
    if v_licenca.mp_assinatura is not null and coalesce(v_licenca.mp_situacao, '') in ('authorized', 'paused', 'pending') then
        return jsonb_build_object('ok', false, 'erro', 'ja_assina',
            'mensagem', 'Você já tem uma assinatura ativa. Para mudar de plano, fale com a gente no WhatsApp.');
    end if;
    select * into v_cliente from public.clientes where id = v_licenca.cliente_id;
    return jsonb_build_object(
        'ok', true, 'pedido', v_pedido.id, 'licenca', v_licenca.id, 'valor', v_pedido.valor,
        'plano', (select nome from public.mensalidade_planos where id = v_pedido.plano_id),
        'modulos', to_jsonb(case when cardinality(v_pedido.modulos) > 0 then v_pedido.modulos
                                 else public.dumtech_plano_base() || public.dumtech_adicionais_validos(v_pedido.adicionais) end),
        'email', v_cliente.email, 'nome', v_cliente.nome, 'tipo', v_licenca.tipo, 'expira_em', v_licenca.expira_em);
end;
$$;

/** Marca o pedido enquanto o cartao vai ao MP (dois cliques nao viram duas assinaturas). */
create or replace function public.dumtech_mp_processando(p_pedido uuid, p_ligar boolean)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
    if p_ligar then
        update public.assinatura_pedidos set situacao = 'processando'
         where id = p_pedido and situacao = 'aguardando';
    else
        update public.assinatura_pedidos set situacao = 'aguardando'
         where id = p_pedido and situacao = 'processando';
    end if;
    return jsonb_build_object('ok', found);
end;
$$;

/** O MP autorizou: confirma o pedido e guarda a assinatura. O mesmo aviso de novo nao faz nada. */
create or replace function public.dumtech_mp_confirmar(
    p_pedido   uuid,
    p_mp       text,
    p_situacao text default 'authorized',
    p_inicio   date default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_pedido  public.assinatura_pedidos;
    v_licenca public.licencas;
    r         jsonb;
begin
    if coalesce(p_mp, '') !~ '^[A-Za-z0-9_-]{6,64}$' then
        return jsonb_build_object('ok', false, 'erro', 'mp', 'mensagem', 'Código de assinatura inválido.');
    end if;
    select * into v_pedido from public.assinatura_pedidos where id = p_pedido for update;
    if not found then
        return jsonb_build_object('ok', false, 'erro', 'pedido', 'mensagem', 'Pedido não encontrado.');
    end if;
    select * into v_licenca from public.licencas where id = v_pedido.licenca_id for update;
    if v_licenca.tipo = 'vitalicia' then
        return jsonb_build_object('ok', false, 'erro', 'tipo', 'mensagem', 'Licença vitalícia não vira mensalidade.');
    end if;
    if v_pedido.situacao = 'confirmado' then
        return jsonb_build_object('ok', true, 'mudou', false, 'licenca', v_licenca.id);
    end if;
    -- pagou depois da limpeza: o pedido volta (o dinheiro manda)
    if v_pedido.situacao = 'descartado' then
        update public.assinatura_pedidos set situacao = 'processando', resolvido_em = null where id = p_pedido;
    end if;

    perform set_config('dumtech.origem', 'mercado_pago', true);
    r := public.dumtech__confirmar_assinatura(p_pedido);
    perform set_config('dumtech.origem', '', true);
    if not coalesce((r->>'ok')::boolean, false) then
        return r;
    end if;

    -- a assinatura antiga (cancelada) desta licenca da lugar a nova
    update public.licencas set mp_assinatura = null where mp_assinatura = p_mp and id <> v_licenca.id;
    update public.licencas set mp_assinatura = p_mp, mp_situacao = left(coalesce(p_situacao, ''), 30)
     where id = v_licenca.id;
    update public.assinatura_pedidos set mp_assinatura = p_mp, inicio_cobranca = p_inicio where id = p_pedido;
    return r || jsonb_build_object('mudou', true, 'inicio', p_inicio);
end;
$$;

/** O que o MP disse sobre uma assinatura: falhou, em dia, cancelou (ou nada). */
create or replace function public.dumtech_mp_aplicar(
    p_mp       text,
    p_acao     text,
    p_ate      date default null,
    p_situacao text default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
    v_licenca public.licencas;
    v_ate     date;
    r         jsonb;
begin
    select * into v_licenca from public.licencas where mp_assinatura = p_mp for update;
    if not found then
        return jsonb_build_object('ok', false, 'erro', 'licenca', 'mensagem', 'Nenhuma licença com esta assinatura.');
    end if;
    if v_licenca.tipo <> 'assinatura' then
        return jsonb_build_object('ok', false, 'erro', 'tipo', 'mensagem', 'Licença sem mensalidade.');
    end if;
    if p_situacao is not null then
        update public.licencas set mp_situacao = left(p_situacao, 30) where id = v_licenca.id;
    end if;

    -- so muda (e so manda e-mail) quando a situacao muda de verdade; cancelada nao volta por aviso
    if p_acao not in ('em_dia', 'falhou', 'cancelou')
       or v_licenca.cobranca_motivo is not distinct from 'cancelou'
       or (p_acao = 'em_dia' and v_licenca.cobranca_motivo is null and v_licenca.expira_em is null)
       or (p_acao = 'falhou' and v_licenca.cobranca_motivo is not distinct from 'falhou') then
        return jsonb_build_object('ok', true, 'mudou', false, 'licenca', v_licenca.id);
    end if;

    v_ate := case when p_acao = 'cancelou' and p_ate >= current_date then p_ate end;
    perform set_config('dumtech.origem', 'mercado_pago', true);
    r := public.dumtech__cobranca(v_licenca.id, p_acao, v_ate);
    perform set_config('dumtech.origem', '', true);
    return r || jsonb_build_object('mudou', coalesce((r->>'ok')::boolean, false));
end;
$$;

/** Registro de cada aviso; guarda 90 dias. */
create or replace function public.dumtech_mp_aviso(p_tipo text, p_recurso text, p_resultado text, p_erro text default '')
returns void language sql security definer set search_path = ''
as $$
    delete from public.mp_avisos where recebido_em < now() - interval '90 days';
    insert into public.mp_avisos (tipo, recurso, resultado, erro)
    values (left(coalesce(p_tipo, ''), 60), left(coalesce(p_recurso, ''), 80),
            left(coalesce(p_resultado, ''), 200), left(coalesce(p_erro, ''), 500));
$$;

/** As assinaturas que a conferencia diaria olha no MP. */
create or replace function public.dumtech_mp_assinaturas()
returns setof jsonb language sql stable security definer set search_path = ''
as $$
    select jsonb_build_object('licenca', l.id, 'mp', l.mp_assinatura, 'motivo', l.cobranca_motivo)
      from public.licencas l
     where l.tipo = 'assinatura' and l.mp_assinatura is not null
       and coalesce(l.mp_situacao, '') <> 'cancelled';
$$;

/** Os testes que vencem em 2 dias ou hoje e ainda nao foram lembrados (marca ao devolver). */
create or replace function public.dumtech_mp_lembretes()
returns setof jsonb language sql security definer set search_path = ''
as $$
    with alvo as (
        select l.id, case when l.expira_em = current_date then 'teste_fim' else 'teste_2d' end as tipo
          from public.licencas l
         where l.tipo = 'teste' and l.status <> 'cancelada'
           and l.expira_em in (current_date, current_date + 2)
    ), novos as (
        insert into public.mensalidade_lembretes (licenca_id, tipo)
        select id, tipo from alvo
        on conflict (licenca_id, tipo) do nothing
        returning licenca_id, tipo
    )
    select jsonb_build_object('licenca', n.licenca_id, 'tipo', n.tipo, 'nome', c.nome, 'email', c.email,
                              'chave', l.chave, 'ate', l.expira_em)
      from novos n
      join public.licencas l on l.id = n.licenca_id
      join public.clientes c on c.id = l.cliente_id;
$$;

/** Pedido que ninguem pagou em 7 dias sai da fila. */
create or replace function public.dumtech_mp_limpar_pedidos()
returns integer language sql security definer set search_path = ''
as $$
    with x as (
        update public.assinatura_pedidos set situacao = 'descartado', resolvido_em = now()
         where situacao in ('aguardando', 'processando') and criado_em < now() - interval '7 days'
        returning 1)
    select count(*)::integer from x;
$$;

-- ================================================== 8. O PAINEL ==========
/** A assinatura do MP de uma licenca (o servidor precisa antes de cancelar ou mudar o valor). */
create or replace function public.dumtech_mp_da_licenca(p_licenca uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
    v_licenca public.licencas;
begin
    perform public.dumtech_painel_portao();
    select * into v_licenca from public.licencas where id = p_licenca;
    if not found then
        return jsonb_build_object('ok', false, 'erro', 'licenca');
    end if;
    return jsonb_build_object('ok', true, 'tipo', v_licenca.tipo, 'mp_assinatura', v_licenca.mp_assinatura,
                              'mp_situacao', v_licenca.mp_situacao, 'valor', v_licenca.valor_mensal);
end;
$$;

create or replace view public.painel_mp_avisos with (security_invoker = true) as
select id, tipo, recurso, recebido_em, resultado, erro
  from public.mp_avisos
 where erro <> '' and recebido_em > now() - interval '30 days'
 order by id desc;

-- a tela Mensalidades ve a assinatura do MP (colunas novas no fim)
create or replace view public.painel_mensalidades with (security_invoker = true) as
select l.id                 as licenca_id,
       l.chave,
       l.tipo,
       l.status,
       l.cliente_id,
       c.nome,
       c.email,
       c.telefone,
       public.dumtech_situacao_cobranca(l.tipo, l.expira_em) as situacao,
       l.expira_em,
       l.cobranca_motivo,
       l.cobranca_desde,
       l.assinatura_desde,
       l.criado_em,
       coalesce(itens.modulos, '{}'::text[]) as modulos,
       coalesce(itens.adicionais, '{}'::text[]) as adicionais,
       l.plano_id,
       p.nome as plano_nome,
       coalesce(l.valor_mensal, public.dumtech_valor_dos_modulos(itens.modulos)) as valor,
       l.valor_mensal,
       l.max_computadores,
       (select count(*) from public.ativacoes a where a.licenca_id = l.id)::integer as computadores,
       l.observacoes,
       l.mp_assinatura,
       l.mp_situacao
  from public.licencas l
  join public.clientes c on c.id = l.cliente_id
  left join public.mensalidade_planos p on p.id = l.plano_id
  left join lateral (
        select array_agg(pr.codigo order by pr.codigo) as modulos,
               array_agg(pr.codigo order by pr.codigo)
                 filter (where pr.codigo = any(public.dumtech_plano_adicionais())) as adicionais
          from public.licenca_produtos lp
          join public.produtos pr on pr.id = lp.produto_id
         where lp.licenca_id = l.id
  ) itens on true
 where l.tipo in ('assinatura', 'teste');

-- ================================================== 9. PERMISSOES ========
-- o miolo: so as funcoes daqui (como dono)
revoke execute on function public.dumtech__confirmar_assinatura(uuid)  from public, anon, authenticated, service_role;
revoke execute on function public.dumtech__cobranca(uuid, text, date)  from public, anon, authenticated, service_role;
revoke execute on function public.dumtech__ajustar_assinatura(uuid, uuid, text[], numeric, integer, date, text)
    from public, anon, authenticated, service_role;

-- o servidor (Edge Function mensalidade, com a chave service_role)
do $$
declare
    v_funcao text;
begin
    foreach v_funcao in array array[
        'public.dumtech_mp_segredo(uuid, text)', 'public.dumtech_mp_pedido(uuid, text)',
        'public.dumtech_mp_processando(uuid, boolean)', 'public.dumtech_mp_confirmar(uuid, text, text, date)',
        'public.dumtech_mp_aplicar(text, text, date, text)', 'public.dumtech_mp_aviso(text, text, text, text)',
        'public.dumtech_mp_assinaturas()', 'public.dumtech_mp_lembretes()', 'public.dumtech_mp_limpar_pedidos()'] loop
        execute format('revoke execute on function %s from public, anon, authenticated', v_funcao);
        execute format('grant execute on function %s to service_role', v_funcao);
    end loop;
end;
$$;

-- o painel
revoke execute on function public.dumtech_mp_da_licenca(uuid) from public, anon;
grant  execute on function public.dumtech_mp_da_licenca(uuid) to authenticated;
revoke all on public.painel_mp_avisos from public, anon;
grant select on public.painel_mp_avisos to authenticated;
revoke all on public.painel_mensalidades from public, anon;
grant select on public.painel_mensalidades to authenticated;
