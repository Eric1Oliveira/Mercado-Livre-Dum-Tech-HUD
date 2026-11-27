// O coracao da Edge Function `mensalidade` (sem Deno, sem rede: banco e e-mail
// entram por parametro). Testado em supabase/functions/tests/mensalidade.test.mjs.
//
//   cadastro  o site: teste gratis e pedido de assinatura. A chave vai SO por
//             e-mail, e a resposta ao navegador e a mesma para todo mundo -
//             nao da para descobrir quem ja e cliente digitando um e-mail.
//   admin     o painel: confirmar, descartar, cobranca falhou, em dia,
//             cancelou e estender teste. O banco decide se quem chamou e admin
//             (a funcao chama com o token dele), e cada acao manda o seu e-mail.
//
//   assinar   o site manda o token do cartao (Card Payment Brick): o servidor
//             cria a assinatura no Mercado Pago com o valor DO PEDIDO e confirma.
//   mp        o aviso do Mercado Pago (webhook): confere a assinatura do aviso,
//             busca o recurso na API e aplica (em dia, falhou, cancelou).
//   rotina    uma vez por dia (pg_cron): confere as assinaturas no MP, lembra
//             o fim do teste e limpa pedido abandonado.
//
// Os e-mails falam com o dono de um pequeno negocio: frases completas, o que
// muda para ele, nenhum termo tecnico.

import { hashSegredo, novoSegredo } from "../checkout/nucleo.ts";
import { emailValido, uuidValido } from "../enviar-chave/nucleo.ts";
import {
  type MP, acaoDoAviso, assinaturaConfere, buscarAssinatura, buscarParcela, cancelarAssinatura, criarAssinatura,
  iguais, mudarValor, quemSou,
} from "./mp.ts";

export type Carta = { assunto: string; texto: string; html: string };
type Envio = Carta & { para: string };
export type Rpc = (funcao: string, parametros: Record<string, unknown>) => Promise<any>;
/** rpc com o token de quem chamou: o status importa (403 = nao e admin). */
export type RpcDoChamador = (funcao: string, parametros: Record<string, unknown>) =>
  Promise<{ status: number; dados: any }>;

export type Ambiente = {
  site: string;        // https://dumtechsolution.com (sem barra no fim)
  whatsapp: string;    // 5511978042160
  rpc: Rpc;            // service_role
  enviarEmail?: (carta: Envio) => Promise<boolean>;
  mp?: MP;                  // ausente = MP_ACCESS_TOKEN nao configurado
  segredoWebhook?: string;  // MP_WEBHOOK_SECRET
  segredoRotina?: string;   // DUMTECH_ROTINA_SEGREDO
  hoje?: () => string;      // AAAA-MM-DD (testes)
};

type Resposta = { status: number; corpo: Record<string, unknown> };
type Dados = Record<string, any>;

const SEGREDO_PEDIDO = /^[A-Za-z0-9_-]{40,64}$/;
const TOKEN_CARTAO = /^[A-Za-z0-9_-]{8,200}$/;
const ROTAS = ["cadastro", "admin", "assinar", "mp", "rotina"] as const;
export type Rota = typeof ROTAS[number] | "";

/** Hoje no Brasil (UTC-3), AAAA-MM-DD. */
const hojeNoBrasil = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

const NOMES: Record<string, string> = {
  VENDAS: "Vendas", ESTOQUE: "Estoque", FINANCEIRO: "Financeiro",
  AGENDA: "Agenda", CLIENTES: "Clientes", ORCAMENTOS: "Orçamentos", ORDENS: "Ordem de Serviço",
};
const ADICIONAIS = new Set(["AGENDA", "CLIENTES", "ORCAMENTOS", "ORDENS"]);
const CODIGO = /^[A-Z][A-Z0-9_]{1,30}$/;
const DATA = /^\d{4}-\d{2}-\d{2}$/;

export function rotaDe(caminho: string): Rota {
  const fim = caminho.replace(/\/+$/, "").split("/").pop() ?? "";
  return (ROTAS as readonly string[]).includes(fim) ? fim as Rota : "";
}

// ================================================================ cadastro ==
export async function cadastro(amb: Ambiente, corpo: Dados, ip: string): Promise<Resposta> {
  const nome = String(corpo.nome ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  const email = String(corpo.email ?? "").trim().toLowerCase();
  const telefone = String(corpo.whatsapp ?? "").replace(/\D/g, "").slice(0, 20);
  const adicionais = Array.isArray(corpo.adicionais)
    ? [...new Set(corpo.adicionais.slice(0, 10).map((c: unknown) => String(c).trim().toUpperCase()))]
        .filter((c) => ADICIONAIS.has(c))
    : [];
  const assinar = corpo.assinar === true;
  const plano = corpo.plano == null || corpo.plano === "" ? null : String(corpo.plano);
  const cupom = String(corpo.cupom ?? "").trim().toUpperCase();

  if (!nome) return recusa(400, "nome", "Conte para a gente o seu nome ou o da sua empresa.");
  if (!emailValido(email) || email.length > 160) {
    return recusa(400, "email_invalido", "Confira o e-mail digitado: é por ele que a sua chave chega.");
  }
  if (telefone && telefone.length < 10) {
    return recusa(400, "whatsapp", "Confira o WhatsApp: coloque o DDD e o número.");
  }
  if (plano !== null && !uuidValido(plano)) {
    return recusa(400, "plano", "Esse plano não está mais disponível. Escolha outro, por favor.");
  }
  if (cupom && !/^[A-Z0-9_-]{3,32}$/.test(cupom)) {
    return recusa(400, "cupom", "Confira o código do cupom: só letras, números e traço.");
  }
  if (!amb.enviarEmail) {
    return recusa(501, "email", "O envio de e-mail ainda não está ligado. Chame a DumTech no WhatsApp.");
  }

  const dados = await amb.rpc("dumtech_cadastrar_mensal", {
    p_nome: nome, p_email: email, p_telefone: telefone, p_adicionais: adicionais,
    p_assinar: assinar, p_ip: ip, p_plano: plano, p_cupom: cupom,
  });
  if (!dados) return recusa(502, "servidor", "Não conseguimos falar com a DumTech agora. Tente de novo em instantes.");
  if (!dados.ok) {
    return recusa(dados.erro === "muitas_tentativas" ? 429 : 400, String(dados.erro ?? "erro"),
                  String(dados.mensagem ?? "Não deu para concluir o cadastro."));
  }

  const montar = dados.caso === "vitalicio" ? cartas.vitalicio
    : dados.caso === "ja_assina" ? cartas.jaAssina
    : dados.caso === "ja_tem" ? cartas.jaTem : cartas.boasVindas;
  const entregue = await amb.enviarEmail({ para: email, ...montar(dados, amb) });
  if (!entregue) {
    return recusa(502, "email", "Não conseguimos enviar o e-mail agora. Tente de novo em alguns minutos.");
  }

  // cartao ligado: o pedido e o segredo que abrem a etapa do cartao. Quem nao
  // ganhou pedido (vitalicio, ja assina) recebe um que nao abre nada - a
  // resposta tem o mesmo formato para todos.
  let pedido: string | null = null;
  let segredo: string | null = null;
  if (dados.assinar === true && dados.automatica === true) {
    segredo = novoSegredo();
    const guardou = uuidValido(dados.pedido)
      && await amb.rpc("dumtech_mp_segredo", { p_pedido: dados.pedido, p_hash: await hashSegredo(segredo) });
    pedido = guardou ? String(dados.pedido) : crypto.randomUUID();
  }

  // a MESMA resposta para todos os casos: o que muda vai so no e-mail
  return {
    status: 200,
    corpo: {
      ok: true,
      assinar: dados.assinar === true,
      link: dados.assinar === true ? String(dados.link ?? "") : "",
      valor: dados.assinar === true ? Number(dados.valor ?? 0) : null,
      dias_teste: Number(dados.dias_teste ?? 7),
      pedido,
      segredo,
    },
  };
}

// ================================================================= assinar ==
/** O cartao do site vira assinatura no MP, com o valor do pedido gravado. */
export async function assinar(amb: Ambiente, corpo: Dados): Promise<Resposta> {
  const pedido = String(corpo.pedido ?? "");
  const segredo = String(corpo.segredo ?? "");
  const token = String(corpo.token ?? "");
  if (!uuidValido(pedido) || !SEGREDO_PEDIDO.test(segredo)) {
    return recusa(400, "pedido", "Este pedido não vale mais. Volte ao plano e clique em Assinar de novo.");
  }
  if (!TOKEN_CARTAO.test(token)) return recusa(400, "cartao", "Os dados do cartão não chegaram. Digite de novo, por favor.");
  if (!amb.mp) {
    return recusa(503, "indisponivel",
      "A assinatura com cartão ainda não está ligada. Chame a gente no WhatsApp que a gente resolve na hora.");
  }

  const p = await amb.rpc("dumtech_mp_pedido", { p_pedido: pedido, p_hash: await hashSegredo(segredo) });
  if (!p) return recusa(502, "servidor", "Não conseguimos falar com a DumTech agora. Tente de novo em instantes.");
  if (!p.ok) {
    return recusa(p.erro === "muitas_tentativas" ? 429 : 400, String(p.erro ?? "pedido"),
                  String(p.mensagem ?? "Este pedido não vale mais."));
  }
  const trava = await amb.rpc("dumtech_mp_processando", { p_pedido: pedido, p_ligar: true });
  if (!trava?.ok) {
    return recusa(409, "pedido", "Este pagamento já está sendo processado. Aguarde um instante e confira o seu e-mail.");
  }

  const inicio = inicioDaCobranca(p, (amb.hoje ?? hojeNoBrasil)());
  const criada = await criarAssinatura(amb.mp, {
    pedido, email: String(p.email), token, valor: Number(p.valor), motivo: `DumTech Hub - ${plano(p)}`,
    inicio: inicio ? `${inicio}T12:00:00.000-03:00` : null, volta: `${amb.site}/`,
  });
  if (!criada.ok) {
    await amb.rpc("dumtech_mp_processando", { p_pedido: pedido, p_ligar: false });
    if (criada.temporario) await registrar(amb, "assinar", pedido, "", criada.recusa);
    // o motivo do MP vai para o log da funcao e no campo detalhe (a tela mostra so a frase)
    console.warn(`assinar recusado (pedido ${pedido}): ${criada.recusa}`);
    const r = recusa(criada.temporario ? 503 : 402, criada.temporario ? "temporario" : "cartao", criada.mensagem);
    return { ...r, corpo: { ...r.corpo, detalhe: criada.recusa } };
  }

  const c = await amb.rpc("dumtech_mp_confirmar",
    { p_pedido: pedido, p_mp: criada.id, p_situacao: criada.situacao, p_inicio: inicio });
  if (!c?.ok) {
    // a assinatura existe no MP: o aviso dele confirma daqui a pouco
    await registrar(amb, "assinar", criada.id, "", `confirmar: ${c?.erro ?? "sem resposta do banco"}`);
    return { status: 200, corpo: { ok: true, pendente: true } };
  }
  if (c.mudou) await avisarCliente(amb, cartas.confirmada, { ...c, automatico: true, inicio });
  return { status: 200, corpo: { ok: true, inicio } };
}

/** Teste em andamento: a 1a cobranca e no dia seguinte ao fim do teste. Senao, agora (null). */
function inicioDaCobranca(p: Dados, hoje: string): string | null {
  const fim = String(p.expira_em ?? "");
  if (p.tipo !== "teste" || !/^\d{4}-\d{2}-\d{2}$/.test(fim) || fim < hoje) return null;
  return new Date(Date.parse(`${fim}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

// ================================================================== aviso ==
/** O webhook do MP. Nunca acredita no corpo: confere a assinatura e busca na API. */
export async function aviso(
  amb: Ambiente,
  consulta: URLSearchParams,
  cabecalhos: { assinatura: string | null; pedido: string | null },
  corpo: Dados,
): Promise<Resposta> {
  if (!amb.mp || !amb.segredoWebhook) return { status: 503, corpo: { ok: false } };
  const tipo = String(consulta.get("type") ?? consulta.get("topic") ?? corpo?.type ?? "");
  const id = String(consulta.get("data.id") ?? corpo?.data?.id ?? "");
  if (!(await assinaturaConfere(amb.segredoWebhook, cabecalhos, id))) return { status: 401, corpo: { ok: false } };

  if (tipo === "subscription_preapproval") {
    const r = await buscarAssinatura(amb.mp, id).catch(() => null);
    if (!r) {
      await registrar(amb, tipo, id, "", "não deu para ler a assinatura no Mercado Pago");
      return { status: 500, corpo: { ok: false } };
    }
    const a = acaoDoAviso("assinatura", r);
    if (a.acao === "confirmar") {
      if (!uuidValido(r.pedido)) {
        await registrar(amb, tipo, id, "", "assinatura sem pedido da DumTech");
        return { status: 200, corpo: { ok: true } };
      }
      const c = await amb.rpc("dumtech_mp_confirmar",
        { p_pedido: r.pedido, p_mp: r.id, p_situacao: r.situacao, p_inicio: null });
      if (c?.ok && c.mudou) await avisarCliente(amb, cartas.confirmada, { ...c, automatico: true });
      await registrar(amb, tipo, id, c?.ok ? (c.mudou ? "confirmou" : "ja confirmada") : "", c?.ok ? "" : `confirmar: ${c?.erro ?? "sem resposta"}`);
      return { status: 200, corpo: { ok: true } };
    }
    await aplicar(amb, tipo, id, r.id, a.acao, a.ate ?? null, r.situacao);
    return { status: 200, corpo: { ok: true } };
  }

  if (tipo === "subscription_authorized_payment") {
    const r = await buscarParcela(amb.mp, id).catch(() => null);
    if (!r) {
      await registrar(amb, tipo, id, "", "não deu para ler a parcela no Mercado Pago");
      return { status: 500, corpo: { ok: false } };
    }
    const a = acaoDoAviso("parcela", r);
    await aplicar(amb, tipo, id, r.assinatura, a.acao, null, null);
    return { status: 200, corpo: { ok: true } };
  }

  return { status: 200, corpo: { ok: true, ignorado: true } };
}

const CARTA_DA_ACAO: Record<string, (d: Dados, amb: Ambiente) => Carta> = {
  em_dia: (d, amb) => cartas.emDia(d, amb),
  falhou: (d, amb) => cartas.falhou(d, amb),
  cancelou: (d, amb) => cartas.cancelou(d, amb),
};

/** Leva ao banco o que o MP disse; o e-mail so sai quando a situacao mudou de verdade. */
async function aplicar(amb: Ambiente, tipo: string, recurso: string, mp: string, acao: string,
                       ate: string | null, situacao: string | null): Promise<void> {
  if (acao === "nada") {
    if (situacao) await amb.rpc("dumtech_mp_aplicar", { p_mp: mp, p_acao: "nada", p_ate: null, p_situacao: situacao });
    await registrar(amb, tipo, recurso, "nada a fazer", "");
    return;
  }
  const r = await amb.rpc("dumtech_mp_aplicar", { p_mp: mp, p_acao: acao, p_ate: ate, p_situacao: situacao });
  if (r?.ok && r.mudou && CARTA_DA_ACAO[acao]) await avisarCliente(amb, CARTA_DA_ACAO[acao], r);
  await registrar(amb, tipo, recurso, r?.ok ? `${acao}${r.mudou ? "" : " (sem mudança)"}` : "",
                  r?.ok ? "" : `${acao}: ${r?.mensagem ?? r?.erro ?? "sem resposta do banco"}`);
}

async function avisarCliente(amb: Ambiente, montar: (d: Dados, amb: Ambiente) => Carta, dados: Dados) {
  if (amb.enviarEmail && emailValido(dados.email)) {
    await amb.enviarEmail({ para: String(dados.email), ...montar(dados, amb) }).catch(() => false);
  }
}

async function registrar(amb: Ambiente, tipo: string, recurso: string, resultado: string, erro: string) {
  await amb.rpc("dumtech_mp_aviso", { p_tipo: tipo, p_recurso: recurso, p_resultado: resultado, p_erro: erro })
    .catch(() => null);
}

// ================================================================= rotina ==
/** Uma vez por dia: conferencia no MP, lembrete do fim do teste e limpeza. */
export async function rotina(amb: Ambiente, segredo: string): Promise<Resposta> {
  if (!amb.segredoRotina || !iguais(String(segredo ?? ""), amb.segredoRotina)) {
    return recusa(401, "sem_acesso", "Rotina sem permissão.");
  }
  let conferidas = 0;
  let lembretes = 0;

  if (amb.mp) {
    const lista: Dados[] = (await amb.rpc("dumtech_mp_assinaturas", {})) ?? [];
    for (const item of lista) {
      const r = await buscarAssinatura(amb.mp, String(item.mp ?? "")).catch(() => null);
      if (!r) {
        await registrar(amb, "conferencia", String(item.mp ?? ""), "", "não deu para ler a assinatura no Mercado Pago");
        continue;
      }
      conferidas++;
      const a = acaoDoAviso("assinatura", r);
      // em dia e confirmacao chegam pelos avisos; a conferencia pega o que se perdeu
      if (a.acao === "cancelou" || a.acao === "falhou") {
        await aplicar(amb, "conferencia", r.id, r.id, a.acao, a.ate ?? null, r.situacao);
      }
    }
  }

  const avisar: Dados[] = (await amb.rpc("dumtech_mp_lembretes", {})) ?? [];
  for (const l of avisar) {
    if (amb.enviarEmail && emailValido(l.email)
        && await amb.enviarEmail({ para: String(l.email), ...cartas.lembreteTeste(l, amb) }).catch(() => false)) {
      lembretes++;
    }
  }

  const descartados = Number((await amb.rpc("dumtech_mp_limpar_pedidos", {})) ?? 0);
  return { status: 200, corpo: { ok: true, conferidas, lembretes, descartados } };
}

// =================================================================== admin ==
type Acao = { funcao: string; id: "pedido" | "licenca"; parametros: (c: Dados) => Dados;
              carta: ((d: Dados, amb: Ambiente) => Carta) | null };

const ACOES: Record<string, Acao> = {
  confirmar: { funcao: "dumtech_confirmar_assinatura", id: "pedido",
               parametros: (c) => ({ p_pedido: c.pedido }),
               carta: (d, amb) => (d.mudanca ? cartas.planoMudou : cartas.confirmada)(d, amb) },
  descartar: { funcao: "dumtech_descartar_assinatura", id: "pedido",
               parametros: (c) => ({ p_pedido: c.pedido }), carta: null },
  falhou:    { funcao: "dumtech_cobranca", id: "licenca",
               parametros: (c) => ({ p_licenca: c.licenca, p_acao: "falhou", p_ate: null }),
               carta: (d, amb) => cartas.falhou(d, amb) },
  em_dia:    { funcao: "dumtech_cobranca", id: "licenca",
               parametros: (c) => ({ p_licenca: c.licenca, p_acao: "em_dia", p_ate: null }),
               carta: (d, amb) => cartas.emDia(d, amb) },
  cancelou:  { funcao: "dumtech_cobranca", id: "licenca",
               parametros: (c) => ({ p_licenca: c.licenca, p_acao: "cancelou",
                                     p_ate: /^\d{4}-\d{2}-\d{2}$/.test(String(c.ate ?? "")) ? c.ate : null }),
               carta: (d, amb) => cartas.cancelou(d, amb) },
  ajustar:   { funcao: "dumtech_ajustar_assinatura", id: "licenca",
               parametros: (c) => ({ p_licenca: c.licenca, p_plano: c.plano ?? null, p_modulos: c.modulos ?? null,
                                     p_valor: c.valor ?? null, p_computadores: c.computadores ?? null,
                                     p_ate: c.ate ?? null, p_observacoes: c.observacoes ?? null }),
               carta: (d, amb) => cartas.ajustado(d, amb) },
  ativar:    { funcao: "dumtech_ativar_assinatura", id: "licenca",
               parametros: (c) => ({ p_licenca: c.licenca, p_plano: c.plano ?? null, p_modulos: c.modulos ?? null,
                                     p_valor: c.valor ?? null }),
               carta: (d, amb) => cartas.confirmada(d, amb) },
  reabrir:   { funcao: "dumtech_reabrir_assinatura", id: "licenca",
               parametros: (c) => ({ p_licenca: c.licenca }),
               carta: (d, amb) => cartas.reaberta(d, amb) },
  estender:  { funcao: "dumtech_estender_teste_mensal", id: "licenca",
               parametros: (c) => ({ p_licenca: c.licenca,
                                     p_dias: Number.isInteger(c.dias) ? c.dias : 7 }),
               carta: (d, amb) => cartas.estendido(d, amb) },
};

export async function admin(amb: Ambiente, corpo: Dados, rpcDoChamador: RpcDoChamador | null): Promise<Resposta> {
  if (!rpcDoChamador) return recusa(401, "sem_sessao", "Entre no painel de novo.");
  if (corpo.acao === "mp_status") return statusDoMP(amb, rpcDoChamador);
  const acao = ACOES[String(corpo.acao ?? "")];
  if (!acao) return recusa(400, "acao", "Ação desconhecida.");
  if (!uuidValido(corpo[acao.id])) return recusa(400, "pedido_invalido", "Pedido inválido.");
  const torto = problemaNaFicha(corpo);
  if (torto) return recusa(400, "dado_invalido", torto);

  // quem paga no cartao: o MP muda primeiro; se ele recusar, o banco nao muda
  if (corpo.acao === "cancelou" || (corpo.acao === "ajustar" && corpo.valor != null)) {
    const falha = await agirNoMP(amb, corpo, rpcDoChamador);
    if (falha) return falha;
  }

  const { status, dados } = await rpcDoChamador(acao.funcao, acao.parametros(corpo));
  if (negado(status, dados)) return recusa(403, "sem_acesso", "Só a DumTech faz isso.");
  if (status >= 400 || !dados) return recusa(502, "servidor", "O banco não respondeu. Tente de novo.");
  if (!dados.ok) return recusa(400, String(dados.erro ?? "erro"), String(dados.mensagem ?? "Não deu certo."));

  let emailEnviado = false;
  if (acao.carta && corpo.avisar !== false && interessaAoCliente(String(corpo.acao), dados)
      && amb.enviarEmail && emailValido(dados.email)) {
    emailEnviado = await amb.enviarEmail({ para: String(dados.email), ...acao.carta(dados, amb) });
  }
  return { status: 200, corpo: { ...dados, ok: true, email_enviado: emailEnviado } };
}

const negado = (status: number, dados: any) => status === 401 || status === 403 || dados?.code === "42501";

/** Cancelar ou mudar o valor de quem tem assinatura no MP. null = pode seguir para o banco. */
async function agirNoMP(amb: Ambiente, corpo: Dados, rpcDoChamador: RpcDoChamador): Promise<Resposta | null> {
  const { status, dados } = await rpcDoChamador("dumtech_mp_da_licenca", { p_licenca: corpo.licenca });
  if (negado(status, dados)) return recusa(403, "sem_acesso", "Só a DumTech faz isso.");
  if (status >= 400 || !dados?.ok || !dados.mp_assinatura || dados.mp_situacao === "cancelled") return null;
  if (!amb.mp) {
    return recusa(503, "mp", "Esta assinatura é paga no cartão, mas o Mercado Pago não está configurado no servidor. " +
                             "Configure a chave antes de mexer nela.");
  }
  if (corpo.acao === "cancelou") {
    return (await cancelarAssinatura(amb.mp, String(dados.mp_assinatura)).catch(() => false)) ? null
      : recusa(502, "mp", "O Mercado Pago não confirmou o cancelamento. Nada mudou aqui; tente de novo.");
  }
  if (Number(corpo.valor) === Number(dados.valor)) return null;
  return (await mudarValor(amb.mp, String(dados.mp_assinatura), Number(corpo.valor)).catch(() => false)) ? null
    : recusa(502, "mp", "O Mercado Pago não aceitou o valor novo. Nada mudou aqui; tente de novo.");
}

/** O cartao "Mercado Pago" do painel: conectado a qual conta, teste ou producao. */
async function statusDoMP(amb: Ambiente, rpcDoChamador: RpcDoChamador): Promise<Resposta> {
  // o portao do admin: qualquer licenca serve, o que importa e o 403
  const { status, dados } = await rpcDoChamador("dumtech_mp_da_licenca",
    { p_licenca: "00000000-0000-0000-0000-000000000000" });
  if (negado(status, dados)) return recusa(403, "sem_acesso", "Só a DumTech faz isso.");
  const eu = amb.mp ? await quemSou(amb.mp) : null;
  return {
    status: 200,
    corpo: {
      ok: true, configurado: Boolean(eu), conta: eu?.conta ?? "", teste: Boolean(amb.mp?.token.startsWith("TEST-") || eu?.teste),
      webhook: Boolean(amb.segredoWebhook), rotina: Boolean(amb.segredoRotina),
    },
  };
}

/** O que vem do painel para a ficha, conferido antes do banco. Vazio = tudo certo. */
function problemaNaFicha(c: Dados): string {
  if (c.plano != null && !uuidValido(c.plano)) return "Plano inválido.";
  if (c.modulos != null && (!Array.isArray(c.modulos) || c.modulos.length > 20
                            || !c.modulos.every((m: unknown) => CODIGO.test(String(m).toUpperCase())))) {
    return "Módulos inválidos.";
  }
  if (c.valor != null && (typeof c.valor !== "number" || !Number.isFinite(c.valor) || c.valor < 0)) {
    return "Confira o valor do mês.";
  }
  if (c.computadores != null && (!Number.isInteger(c.computadores) || c.computadores < 1 || c.computadores > 50)) {
    return "Escolha de 1 a 50 computadores.";
  }
  if (c.ate != null && !DATA.test(String(c.ate))) return "Confira a data.";
  if (c.observacoes != null && (typeof c.observacoes !== "string" || c.observacoes.length > 2000)) {
    return "As anotações passaram do tamanho.";
  }
  return "";
}

/** Ajuste so de anotacao e assunto interno: o cliente nao precisa de e-mail. */
function interessaAoCliente(acao: string, dados: Dados): boolean {
  if (acao !== "ajustar") return true;
  return Object.keys(dados.mudou ?? {}).some((k) => ["modulos", "plano", "valor", "computadores", "ate"].includes(k));
}

function recusa(status: number, erro: string, mensagem: string): Resposta {
  return { status, corpo: { ok: false, erro, mensagem } };
}

// ================================================================== textos ==
const escapar = (texto: unknown) =>
  String(texto ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function dataCurta(valor: unknown): string {
  const [ano, mes, dia] = String(valor ?? "").slice(0, 10).split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : "";
}

const dinheiro = (valor: unknown) =>
  `R$ ${Number(valor ?? 0).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;

function primeiroNome(nome: unknown): string {
  return String(nome ?? "").trim().split(/\s+/)[0] ?? "";
}

function telefoneLegivel(whatsapp: string): string {
  const d = whatsapp.replace(/\D/g, "").replace(/^55/, "");
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : whatsapp;
}

/** "Agenda e Ordem de Serviço" */
function lista(codigos: unknown): string {
  const nomes = (Array.isArray(codigos) ? codigos : []).map((c) => NOMES[String(c)]).filter(Boolean);
  return nomes.length <= 1 ? (nomes[0] ?? "") : `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}`;
}

/** "Salão (Agenda, Clientes e Financeiro)", ou os modulos montados, ou a base + adicionais. */
function plano(dados: Dados): string {
  const modulos = Array.isArray(dados.modulos) && dados.modulos.length ? lista(dados.modulos) : "";
  if (dados.plano) return modulos ? `${dados.plano} (${modulos})` : String(dados.plano);
  if (modulos) return modulos;
  const extras = lista(dados.adicionais);
  return extras ? `Vendas, Estoque e Financeiro, mais ${extras}` : "Vendas, Estoque e Financeiro";
}

type Bloco = { p?: string; chave?: string; botao?: { texto: string; link: string }; passos?: string[] };

/** Monta o texto puro e o HTML a partir dos mesmos blocos (assim os dois nunca divergem). */
function carta(amb: Ambiente, dados: Dados, assunto: string, titulo: string, blocos: Bloco[]): Carta {
  const nome = primeiroNome(dados.nome);
  const ola = nome ? `Olá, ${nome}!` : "Olá!";
  const contato = `Qualquer dúvida, é só responder este e-mail ou chamar a gente no WhatsApp: ${telefoneLegivel(amb.whatsapp)}.`;

  const texto: string[] = [ola, ""];
  for (const b of blocos) {
    if (b.p) texto.push(b.p, "");
    if (b.chave) texto.push(`Sua chave: ${b.chave}`, "");
    if (b.passos) texto.push(...b.passos.map((passo, i) => `${i + 1}. ${passo}`), "");
    if (b.botao) texto.push(`${b.botao.texto}: ${b.botao.link}`, "");
  }
  texto.push(contato, "", "Equipe DumTech");

  const corpo = blocos.map((b) => {
    if (b.p) return `<p style="margin:0 0 14px">${escapar(b.p)}</p>`;
    if (b.chave) {
      return `<div style="font-size:12px;color:#75758a;margin:4px 0 6px">Sua chave</div>
<div style="font-family:Consolas,monospace;font-size:22px;font-weight:700;letter-spacing:.06em;background:#f1effe;color:#3b2aa8;border-radius:10px;padding:14px 16px;text-align:center;margin:0 0 16px">${escapar(b.chave)}</div>`;
    }
    if (b.passos) {
      return `<ol style="margin:0 0 16px;padding-left:20px">${b.passos.map((passo) => `<li style="margin:0 0 6px">${escapar(passo)}</li>`).join("")}</ol>`;
    }
    if (b.botao) {
      return `<p style="margin:4px 0 18px"><a href="${escapar(b.botao.link)}" style="display:inline-block;background:#7353F6;color:#ffffff;text-decoration:none;font-weight:700;border-radius:10px;padding:12px 20px">${escapar(b.botao.texto)}</a></p>`;
    }
    return "";
  }).join("\n");

  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f6f6f9;font-family:Segoe UI,Arial,sans-serif;color:#1d1d29">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#ffffff;border:1px solid #e6e6ee;border-radius:16px">
<tr><td style="padding:28px 28px 6px"><div style="font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#7353F6">DumTech</div>
<h1 style="margin:10px 0 0;font-size:22px;line-height:1.3">${escapar(titulo)}</h1></td></tr>
<tr><td style="padding:18px 28px 26px;font-size:15px;line-height:1.6;color:#3a3a4c">
<p style="margin:0 0 14px">${escapar(ola)}</p>
${corpo}
<p style="margin:8px 0 0;color:#5a5a6e">${escapar(contato)}</p>
<p style="margin:14px 0 0;color:#5a5a6e">Equipe DumTech</p></td></tr>
</table></td></tr></table></body></html>`;

  return { assunto, texto: texto.join("\n"), html };
}

function blocoDaAssinatura(dados: Dados, amb: Ambiente): Bloco[] {
  if (dados.assinar !== true) return [];
  const resumo = `Você também pediu para assinar o plano ${plano(dados)}, por ${dinheiro(dados.valor)} por mês.`;
  if (dados.automatica === true) {
    return [
      { p: `${resumo} O pagamento é no cartão, direto no site. Se não chegou a terminar, é só voltar ao plano e clicar em Assinar:` },
      { botao: { texto: "Concluir a assinatura", link: `${amb.site}/#plano` } },
      { p: "Enquanto isso, pode usar o programa normalmente." },
    ];
  }
  if (!dados.link) {
    return [{ p: `${resumo} A gente vai chamar você no WhatsApp para combinar o pagamento, combinado?` }];
  }
  return [
    { p: `${resumo} Se ainda não concluiu o pagamento, é por este link:` },
    { botao: { texto: "Concluir a assinatura", link: String(dados.link) } },
    { p: "Assim que o pagamento for confirmado, a gente libera a sua assinatura e avisa você por aqui. Enquanto isso, pode usar o programa normalmente." },
  ];
}

const passosParaComecar = (amb: Ambiente) => [
  `Baixe o DumTech Hub para Windows: ${amb.site}/baixar/`,
  "Abra o programa, informe o seu nome e o seu e-mail e cole a chave quando ele pedir.",
  "Pronto: os módulos aparecem na hora, e tudo funciona mesmo sem internet.",
];

export const cartas = {
  boasVindas(dados: Dados, amb: Ambiente): Carta {
    const dias = Number(dados.dias_teste ?? 7);
    return carta(amb, dados, "Seu teste grátis da DumTech começou", "Seu teste grátis começou!", [
      { p: `Que bom ter você por aqui. O seu teste do DumTech Hub já está liberado: são ${dias} dias com todos os módulos, sem cartão e sem compromisso.` },
      { chave: String(dados.chave ?? "") },
      { p: "Para começar é bem simples:" },
      { passos: passosParaComecar(amb) },
      { p: `O seu teste vai até ${dataCurta(dados.ate)}. Até lá, use à vontade: tudo o que você lançar fica guardado no seu computador.` },
      ...blocoDaAssinatura(dados, amb),
    ]);
  },

  jaTem(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "A sua chave da DumTech", "Aqui está a sua chave", [
      { p: "Recebemos um pedido no site com este e-mail, e você já tem uma chave da DumTech. Ela continua a mesma:" },
      { chave: String(dados.chave ?? "") },
      { p: "Para usar, abra o DumTech Hub, entre em Licença, cole a chave e clique em Ativar. Se ainda não tem o programa, baixe aqui:" },
      { botao: { texto: "Baixar o DumTech Hub", link: `${amb.site}/baixar/` } },
      ...blocoDaAssinatura(dados, amb),
      { p: "Se não foi você que fez esse pedido, pode ignorar este e-mail tranquilamente." },
    ]);
  },

  vitalicio(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "A sua licença DumTech continua sendo para sempre", "A sua licença continua sendo para sempre", [
      { p: "Recebemos um pedido no site com este e-mail e queremos tranquilizar você: a sua licença DumTech é vitalícia e continua valendo para sempre, sem mensalidade." },
      { p: "Você não precisa assinar nada nem pagar nada. As atualizações continuam chegando normalmente." },
      { p: "Quer mais um módulo? É só chamar a gente no WhatsApp, que a gente libera na mesma chave que você já usa." },
      { botao: { texto: "Falar com a DumTech", link: `https://wa.me/${amb.whatsapp}` } },
      { p: "Se não foi você que fez esse pedido, pode ignorar este e-mail." },
    ]);
  },

  confirmada(dados: Dados, amb: Ambiente): Carta {
    const primeira = dataCurta(dados.inicio);
    return carta(amb, dados, "Sua assinatura DumTech está confirmada", "Sua assinatura está confirmada!", [
      { p: dados.automatico
          ? "O seu cartão foi aceito e a sua assinatura está ativa. Muito obrigado pela confiança!"
          : "Recebemos o seu pagamento e a sua assinatura está ativa. Muito obrigado pela confiança!" },
      { p: `O seu plano: ${plano(dados)}, por ${dinheiro(dados.valor)} por mês` +
           (dados.automatico ? ", cobrado no seu cartão pelo Mercado Pago." : ".") },
      ...(primeira ? [{ p: `A primeira cobrança no cartão acontece em ${primeira}, quando o seu teste terminaria. Até lá, você não paga nada.` }] : []),
      ...(dados.automatico ? [{ p: "Você não precisa lembrar de pagar: todo mês a cobrança acontece sozinha, e se quiser cancelar é só falar com a gente." }] : []),
      { p: "Você não precisa fazer nada: em alguns minutos o DumTech Hub se atualiza sozinho com o seu plano. Se quiser ver na hora, abra Licença e clique em Verificar licença." },
      { p: `A sua chave continua a mesma: ${String(dados.chave ?? "")}.` },
    ]);
  },

  planoMudou(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "O seu plano DumTech foi atualizado", "O seu plano foi atualizado", [
      { p: "A mudança que você pediu já está valendo. Obrigado por continuar com a gente!" },
      { p: `O seu plano agora: ${plano(dados)}, por ${dinheiro(dados.valor)} por mês.` },
      { p: "Em alguns minutos o DumTech Hub mostra os módulos novos sozinho. Se quiser ver na hora, abra Licença e clique em Verificar licença." },
    ]);
  },

  falhou(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Não conseguimos confirmar a sua mensalidade", "Um aviso sobre a sua mensalidade", [
      { p: "Passando para avisar, com calma: não conseguimos confirmar o pagamento da sua mensalidade da DumTech. Às vezes é só um cartão que venceu ou foi trocado." },
      { p: `Nada muda por enquanto: o DumTech Hub continua funcionando normalmente até ${dataCurta(dados.ate)}.` },
      { p: "Para resolver, confira se o cartão tem limite ou se foi trocado. Se a assinatura é no cartão, o Mercado Pago tenta cobrar de novo sozinho nos próximos dias. Se precisar, chame a gente no WhatsApp que a gente resolve junto com você." },
      { p: "Se você já pagou, pode desconsiderar este aviso: assim que a confirmação chegar, está tudo certo." },
    ]);
  },

  emDia(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Tudo certo: sua mensalidade está em dia", "Tudo certo com a sua mensalidade", [
      { p: "Boa notícia: o pagamento da sua mensalidade foi confirmado e está tudo em dia. Obrigado!" },
      { p: "O DumTech Hub segue funcionando normalmente. Se ele estava só para consulta, volta a lançar sozinho em alguns minutos." },
    ]);
  },

  cancelou(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Sua assinatura DumTech foi encerrada", "Sua assinatura foi encerrada", [
      { p: `Confirmamos o encerramento da sua assinatura. O DumTech Hub funciona normalmente até ${dataCurta(dados.ate)}.` },
      { p: "Depois disso, ele fica só para consulta: você continua vendo e exportando tudo o que lançou, só não dá para lançar coisas novas. Os seus dados não se perdem e continuam no seu computador." },
      { p: "Se quiser voltar, é só assinar de novo: a sua chave continua a mesma. Obrigado por ter usado a DumTech!" },
    ]);
  },

  ajustado(dados: Dados, amb: Ambiente): Carta {
    const mudou = dados.mudou ?? {};
    const linhas: Bloco[] = [];
    if (mudou.modulos || mudou.plano) linhas.push({ p: `O seu plano agora: ${plano(dados)}.` });
    if (mudou.valor) linhas.push({ p: `O valor do mês passa a ser ${dinheiro(dados.valor)}.` });
    if (mudou.computadores) {
      const n = Number(dados.computadores);
      linhas.push({ p: `Você pode usar o DumTech Hub em até ${n} ${n === 1 ? "computador" : "computadores"}.` });
    }
    if (mudou.ate) linhas.push({ p: `O DumTech Hub funciona normalmente até ${dataCurta(dados.ate)}.` });
    return carta(amb, dados, "Atualizamos a sua assinatura DumTech", "Atualizamos a sua assinatura", [
      { p: "Passando para contar que fizemos um ajuste na sua assinatura da DumTech:" },
      ...linhas,
      { p: "Em alguns minutos o DumTech Hub se atualiza sozinho. Se quiser ver na hora, abra Licença e clique em Verificar licença." },
    ]);
  },

  reaberta(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Sua assinatura DumTech voltou a valer", "Que bom ter você de volta!", [
      { p: "A sua assinatura da DumTech voltou a valer, e o DumTech Hub segue funcionando normalmente." },
      { p: "Se ele estava só para consulta, volta a lançar sozinho em alguns minutos. A sua chave continua a mesma." },
    ]);
  },

  jaAssina(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Você já tem uma assinatura DumTech", "Você já é assinante", [
      { p: "Recebemos um pedido no site com este e-mail, e você já tem uma assinatura ativa com a gente. Para não cobrar duas vezes, não criamos outra." },
      { p: "Quer mudar de plano ou ligar mais um módulo? É só chamar a gente no WhatsApp: a gente ajusta e o valor novo vale a partir da próxima cobrança." },
      { botao: { texto: "Falar com a DumTech", link: `https://wa.me/${amb.whatsapp}` } },
      { p: "Se não foi você que fez esse pedido, pode ignorar este e-mail." },
    ]);
  },

  lembreteTeste(dados: Dados, amb: Ambiente): Carta {
    const ultimo = dados.tipo === "teste_fim";
    return carta(amb, dados,
      ultimo ? "Hoje é o último dia do seu teste DumTech" : "Seu teste DumTech termina em 2 dias",
      ultimo ? "Hoje é o último dia do seu teste" : "Seu teste termina em 2 dias", [
        { p: ultimo
            ? "Passando para lembrar, com carinho: hoje é o último dia do seu teste grátis do DumTech Hub."
            : `Passando para lembrar: o seu teste grátis do DumTech Hub vai até ${dataCurta(dados.ate)}.` },
        { p: "Se o programa está ajudando no dia a dia, é só escolher o plano e assinar com o cartão, direto no site. Tudo o que você já lançou continua no seu computador, do jeito que está." },
        { botao: { texto: "Escolher meu plano", link: `${amb.site}/#plano` } },
        { p: "Se preferir não assinar agora, tudo bem: depois do teste o programa fica só para consulta, e você continua vendo e exportando os seus dados." },
      ]);
  },

  estendido(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Seu teste grátis ganhou mais dias", "Seu teste ganhou mais dias", [
      { p: `Liberamos mais alguns dias de teste para você: agora ele vai até ${dataCurta(dados.ate)}.` },
      { p: "Aproveite para conhecer tudo com calma. O DumTech Hub recebe a data nova sozinho em alguns minutos." },
    ]);
  },
};
