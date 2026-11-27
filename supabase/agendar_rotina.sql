-- =============================================================================
-- A rotina diaria da mensalidade (Mercado Pago), agendada no proprio Supabase.
--
-- Todo dia as 08:00 (Brasilia) o banco chama a Edge Function
-- mensalidade/rotina, que:
--   1. confere cada assinatura no Mercado Pago (aviso perdido se corrige);
--   2. manda o lembrete do fim do teste (2 dias antes e no ultimo dia);
--   3. descarta pedido de assinatura que ninguem pagou em 7 dias.
--
-- Fica fora das migrations porque guarda um segredo e porque o banco de
-- testes (PGlite) nao tem pg_cron. Roda UMA vez, pelo Eric:
--
--   1. Troque COLE_O_SEGREDO_AQUI pelo mesmo valor de DUMTECH_ROTINA_SEGREDO
--      (o segredo das Edge Functions). Nao salve o arquivo com o segredo.
--   2. npx supabase db query --linked -f supabase/agendar_rotina.sql
--
-- Para mudar o segredo depois:
--   select vault.update_secret((select id from vault.secrets where name = 'dumtech_rotina_segredo'), 'NOVO');
-- Para ver se rodou: select * from cron.job_run_details order by start_time desc limit 5;
-- =============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
    if exists (select 1 from vault.secrets where name = 'dumtech_rotina_segredo') then
        perform vault.update_secret((select id from vault.secrets where name = 'dumtech_rotina_segredo'),
                                    'COLE_O_SEGREDO_AQUI');
    else
        perform vault.create_secret('COLE_O_SEGREDO_AQUI', 'dumtech_rotina_segredo',
                                    'O segredo que a rotina diaria manda para mensalidade/rotina');
    end if;
end;
$$;

select cron.unschedule('dumtech-rotina') where exists (select 1 from cron.job where jobname = 'dumtech-rotina');

select cron.schedule('dumtech-rotina', '0 11 * * *', $rotina$
    select net.http_post(
        url := 'https://kpiyhhmtteojqxhhmcyr.supabase.co/functions/v1/mensalidade/rotina',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-dumtech-rotina', (select decrypted_secret from vault.decrypted_secrets
                                  where name = 'dumtech_rotina_segredo')),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000);
$rotina$);

select jobid, jobname, schedule from cron.job where jobname = 'dumtech-rotina';
