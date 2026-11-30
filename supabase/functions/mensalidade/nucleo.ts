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
import { type Bloco, montarCarta } from "../_compartilhado/carta.ts";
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
const ROTAS = ["cadastro", "admin", "assinar", "mp", "rotina", "cancelar"] as const;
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

// ================================================================ cancelar ==
// O cliente cancela sozinho, pelo site (/assinatura/). Tres etapas:
//   pedir     o e-mail vira um link (so o hash do codigo fica no banco). A
//             resposta e a MESMA com ou sem assinatura: ninguem descobre quem e cliente.
//   ver       o link mostra plano, valor e ate quando funciona.
//   confirmar cancela no Mercado Pago PRIMEIRO; so com o "ok" dele o banco
//             encerra (na data da proxima cobranca: o mes pago vale ate o fim).
const LINK_INVALIDO = "Este link não é válido. Peça um novo na página de cancelamento.";

export async function cancelar(amb: Ambiente, corpo: Dados): Promise<Resposta> {
  const etapa = String(corpo.etapa ?? "");
  if (etapa === "pedir") return pedirCancelamento(amb, corpo);
  if (etapa !== "ver" && etapa !== "confirmar") return recusa(400, "etapa", "Pedido inválido.");

  const codigo = String(corpo.codigo ?? "");
  if (!SEGREDO_PEDIDO.test(codigo)) return recusa(400, "invalido", LINK_INVALIDO);
  const hash = await hashSegredo(codigo);
  const v = await amb.rpc("dumtech_cancelar_ver", { p_hash: hash });
  if (!v) return recusa(502, "servidor", "Não conseguimos falar com a DumTech agora. Tente de novo em instantes.");
  if (!v.ok) return recusa(400, String(v.erro ?? "invalido"), String(v.mensagem ?? LINK_INVALIDO));
  if (v.ja_cancelada) {
    return recusa(409, "ja_cancelada", "Esta assinatura já está cancelada. Nenhuma nova cobrança será feita.");
  }

  const ate = await ateQuandoFunciona(amb, v);
  if (etapa === "ver") {
    return { status: 200, corpo: { ok: true, nome: String(v.nome ?? ""), plano: plano(v), valor: v.valor ?? null,
                                   tipo: String(v.tipo ?? ""), ate, cartao: Boolean(v.mp_assinatura) } };
  }

  const motivo = String(corpo.motivo ?? "").trim().slice(0, 500);
  if (v.mp_assinatura) {
    if (!amb.mp) {
      return recusa(503, "indisponivel",
        "Não conseguimos cancelar a cobrança no cartão agora. Chame a gente no WhatsApp que a gente resolve na hora.");
    }
    const cancelou = await cancelarAssinatura(amb.mp, String(v.mp_assinatura)).catch(() => false);
    if (!cancelou) {
      return recusa(502, "mp", "O Mercado Pago não confirmou o cancelamento. Nada mudou: tente de novo em instantes.");
    }
  }

  const c = await amb.rpc("dumtech_cancelar_concluir", { p_hash: hash, p_motivo: motivo, p_ate: ate });
  if (!c?.ok) {
    if (v.mp_assinatura) {
      // a cobranca ja parou no MP: o aviso dele encerra a licenca daqui a pouco
      await registrar(amb, "cancelar", String(v.mp_assinatura), "", `concluir: ${c?.erro ?? "sem resposta do banco"}`);
      return { status: 200, corpo: { ok: true, ate } };
    }
    return recusa(502, "servidor", "Não conseguimos concluir agora. Tente de novo em instantes.");
  }
  await avisarCliente(amb, cartas.cancelou, { ...c, ate: c.ate ?? ate });
  return { status: 200, corpo: { ok: true, ate: c.ate ?? ate } };
}

async function pedirCancelamento(amb: Ambiente, corpo: Dados): Promise<Resposta> {
  const email = String(corpo.email ?? "").trim().toLowerCase();
  if (!emailValido(email)) return recusa(400, "email_invalido", "Confira o e-mail: ele parece incompleto.");
  if (!amb.enviarEmail) {
    return recusa(503, "indisponivel",
      "O envio de e-mail está fora do ar agora. Chame a gente no WhatsApp que a gente cancela para você na hora.");
  }
  const codigo = novoSegredo();
  const r = await amb.rpc("dumtech_cancelar_pedir", { p_email: email, p_hash: await hashSegredo(codigo) });
  if (!r) return recusa(502, "servidor", "Não conseguimos falar com a DumTech agora. Tente de novo em instantes.");
  if (!r.ok && r.erro === "muitas_tentativas") return recusa(429, "muitas_tentativas", String(r.mensagem ?? ""));
  if (r.ok && r.enviar) await avisarCliente(amb, cartas.pedidoCancelamento, { ...r, codigo });
  return { status: 200, corpo: { ok: true } };
}

/** Mensalidade no cartao: o dia da proxima cobranca (o mes pago vale ate la). Teste: o fim do teste. */
async function ateQuandoFunciona(amb: Ambiente, v: Dados): Promise<string | null> {
  const padrao = /^\d{4}-\d{2}-\d{2}/.test(String(v.ate_padrao ?? "")) ? String(v.ate_padrao).slice(0, 10) : null;
  if (v.tipo !== "assinatura" || !v.mp_assinatura || !amb.mp) return padrao;
  const r = await buscarAssinatura(amb.mp, String(v.mp_assinatura)).catch(() => null);
  const hoje = (amb.hoje ?? hojeNoBrasil)();
  return r?.proxima && r.proxima >= hoje ? r.proxima : padrao;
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
function dataCurta(valor: unknown): string {
  const [ano, mes, dia] = String(valor ?? "").slice(0, 10).split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : "";
}

const dinheiro = (valor: unknown) =>
  `R$ ${Number(valor ?? 0).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;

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

/** Monta o e-mail no molde da DumTech (_compartilhado/carta.ts): texto e HTML dos mesmos blocos. */
function carta(amb: Ambiente, dados: Dados, etiqueta: string, assunto: string, titulo: string,
               blocos: Bloco[], previa = ""): Carta {
  return montarCarta({ assunto, etiqueta, titulo, nome: String(dados.nome ?? ""), blocos, previa,
                       whatsapp: amb.whatsapp, site: amb.site });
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

const passosParaComecar = (_amb: Ambiente) => [
  "Baixe e instale o DumTech Hub no computador (o botão está logo abaixo).",
  "Abra o programa, informe o seu nome e o seu e-mail e cole a chave quando ele pedir.",
  "Pronto: os módulos aparecem na hora, e tudo funciona mesmo sem internet.",
];

/** O recado do canhoto da chave: o que a pessoa precisa saber sobre ela. */
const GUARDE = "Guarde com carinho: ela é sua e vale para ativar o programa em qualquer computador.";
const IGNORE = "Não foi você que fez esse pedido? Pode ignorar este e-mail com tranquilidade: nada muda.";

/** Onde o cliente cancela sozinho (pagina /assinatura/ do site). */
const paginaDaAssinatura = (amb: Ambiente) => `${amb.site}/assinatura/`;

export const cartas = {
  boasVindas(dados: Dados, amb: Ambiente): Carta {
    const dias = Number(dados.dias_teste ?? 7);
    return carta(amb, dados, "Teste grátis", "Seu teste grátis da DumTech começou", "Seu teste grátis começou", [
      { p: `Que alegria ter você com a gente! O seu teste do DumTech Hub já está liberado: são ${dias} dias com tudo funcionando, sem cartão e sem compromisso.` },
      { chave: String(dados.chave ?? ""), nota: GUARDE },
      { p: "Para começar, são só três passos:" },
      { passos: passosParaComecar(amb) },
      { botao: { texto: "Baixar o DumTech Hub", link: `${amb.site}/baixar/` } },
      { resumo: [["Seu teste vai até", dataCurta(dados.ate)]] },
      { p: "Use à vontade: tudo o que você lançar fica guardado no seu computador." },
      ...blocoDaAssinatura(dados, amb),
    ], "A sua chave está aqui dentro, junto com o passo a passo para começar.");
  },

  jaTem(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Licença", "Aqui está a sua chave da DumTech", "Aqui está a sua chave", [
      { p: "Recebemos um pedido no site com este e-mail e vimos que você já tem uma chave da DumTech. Ela continua a mesma:" },
      { chave: String(dados.chave ?? ""), nota: GUARDE },
      { p: "Para usar, abra o DumTech Hub, entre em Licença, cole a chave e clique em Ativar. Ainda não tem o programa? É só baixar:" },
      { botao: { texto: "Baixar o DumTech Hub", link: `${amb.site}/baixar/` } },
      ...blocoDaAssinatura(dados, amb),
      { aviso: IGNORE },
    ], "A sua chave continua a mesma: está aqui dentro.");
  },

  vitalicio(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Licença vitalícia", "A sua licença DumTech continua sendo para sempre",
                 "A sua licença continua sendo para sempre", [
      { p: "Recebemos um pedido no site com este e-mail e queremos tranquilizar você: a sua licença DumTech é vitalícia e continua valendo para sempre, sem mensalidade." },
      { p: "Você não precisa assinar nada nem pagar nada. As atualizações continuam chegando normalmente." },
      { p: "Quer mais um módulo? Chame a gente no WhatsApp, que a gente libera na mesma chave que você já usa." },
      { botao: { texto: "Falar com a DumTech", link: `https://wa.me/${amb.whatsapp}` } },
      { aviso: IGNORE },
    ]);
  },

  confirmada(dados: Dados, amb: Ambiente): Carta {
    const primeira = dataCurta(dados.inicio);
    const resumo: [string, string][] = [["Plano", plano(dados)], ["Valor", `${dinheiro(dados.valor)} por mês`]];
    if (dados.automatico) resumo.push(["Pagamento", "Cartão, pelo Mercado Pago"]);
    if (primeira) resumo.push(["Primeira cobrança", primeira]);
    return carta(amb, dados, "Assinatura", "Sua assinatura DumTech está confirmada", "Assinatura confirmada!", [
      { p: dados.automatico
          ? "O seu cartão foi aceito e a sua assinatura já está ativa. Muito obrigado pela confiança!"
          : "Recebemos o seu pagamento e a sua assinatura já está ativa. Muito obrigado pela confiança!" },
      { resumo },
      ...(dados.automatico ? [{ p: primeira
          ? "Até a primeira cobrança você não paga nada. Depois, não precisa lembrar de pagar: todo mês a cobrança acontece sozinha."
          : "Você não precisa lembrar de pagar: todo mês a cobrança acontece sozinha." }] : []),
      { p: "Em alguns minutos o DumTech Hub se atualiza sozinho com o seu plano. Quer ver na hora? Abra Licença e clique em Verificar licença." },
      { chave: String(dados.chave ?? ""), nota: "A sua chave continua a mesma: não precisa trocar nada no programa." },
      { aviso: `Se um dia quiser cancelar, é pelo site, em poucos cliques e sem burocracia: ${paginaDaAssinatura(amb)}` },
    ], "Está tudo certo com o seu plano. Obrigado por escolher a DumTech!");
  },

  planoMudou(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Assinatura", "O seu plano DumTech foi atualizado", "O seu plano foi atualizado", [
      { p: "A mudança que você pediu já está valendo. Obrigado por continuar com a gente!" },
      { resumo: [["Plano", plano(dados)], ["Valor", `${dinheiro(dados.valor)} por mês`]] },
      { p: "Em alguns minutos o DumTech Hub mostra os módulos novos sozinho. Quer ver na hora? Abra Licença e clique em Verificar licença." },
    ]);
  },

  falhou(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Mensalidade", "Não conseguimos confirmar a sua mensalidade", "Um aviso sobre a sua mensalidade", [
      { p: "Passando para avisar, com calma: não conseguimos confirmar o pagamento da sua mensalidade da DumTech. Muitas vezes é só um cartão que venceu ou foi trocado." },
      { resumo: [["Funciona normalmente até", dataCurta(dados.ate)]] },
      { p: "Para resolver, confira se o cartão tem limite ou se foi trocado. Se a assinatura é no cartão, o Mercado Pago tenta cobrar de novo sozinho nos próximos dias. Se precisar, chame a gente no WhatsApp que a gente resolve junto com você." },
      { aviso: "Já pagou? Pode desconsiderar este aviso: assim que a confirmação chegar, está tudo certo." },
    ], "Nada muda por enquanto: o programa continua funcionando.");
  },

  emDia(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Mensalidade", "Tudo certo: sua mensalidade está em dia", "Tudo certo com a sua mensalidade", [
      { p: "Boa notícia: o pagamento da sua mensalidade foi confirmado e está tudo em dia. Obrigado!" },
      { p: "O DumTech Hub segue funcionando normalmente. Se ele estava só para consulta, volta a lançar sozinho em alguns minutos." },
    ]);
  },

  cancelou(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Assinatura", "Sua assinatura DumTech foi encerrada", "Sua assinatura foi encerrada", [
      { p: "Confirmamos o encerramento da sua assinatura. Nenhuma nova cobrança será feita." },
      { resumo: [["O programa funciona normalmente até", dataCurta(dados.ate)]] },
      { p: "Depois disso, ele fica só para consulta: você continua vendo e exportando tudo o que lançou. Os seus dados não se perdem e continuam no seu computador." },
      { p: "Se quiser voltar, é só assinar de novo: a sua chave continua a mesma. Obrigado por ter caminhado com a DumTech!" },
      { botao: { texto: "Ver os planos", link: `${amb.site}/#plano` } },
    ], "Nenhuma nova cobrança será feita. Os seus dados continuam com você.");
  },

  ajustado(dados: Dados, amb: Ambiente): Carta {
    const mudou = dados.mudou ?? {};
    const linhas: [string, string][] = [];
    if (mudou.modulos || mudou.plano) linhas.push(["Plano", plano(dados)]);
    if (mudou.valor) linhas.push(["Valor", `${dinheiro(dados.valor)} por mês`]);
    if (mudou.computadores) {
      const n = Number(dados.computadores);
      linhas.push(["Computadores", `até ${n} ${n === 1 ? "computador" : "computadores"}`]);
    }
    if (mudou.ate) linhas.push(["Funciona normalmente até", dataCurta(dados.ate)]);
    return carta(amb, dados, "Assinatura", "Atualizamos a sua assinatura DumTech", "Atualizamos a sua assinatura", [
      { p: "Passando para contar que fizemos um ajuste na sua assinatura da DumTech:" },
      ...(linhas.length ? [{ resumo: linhas }] : []),
      { p: "Em alguns minutos o DumTech Hub se atualiza sozinho. Quer ver na hora? Abra Licença e clique em Verificar licença." },
    ]);
  },

  reaberta(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Assinatura", "Sua assinatura DumTech voltou a valer", "Que bom ter você de volta!", [
      { p: "A sua assinatura da DumTech voltou a valer, e o DumTech Hub segue funcionando normalmente." },
      { p: "Se ele estava só para consulta, volta a lançar sozinho em alguns minutos. A sua chave continua a mesma." },
    ]);
  },

  jaAssina(dados: Dados, amb: Ambiente): Carta {
    return carta(amb, dados, "Assinatura", "Você já tem uma assinatura DumTech", "Você já é assinante", [
      { p: "Recebemos um pedido no site com este e-mail, e você já tem uma assinatura ativa com a gente. Para não cobrar duas vezes, não criamos outra." },
      { p: "Quer mudar de plano ou ligar mais um módulo? Chame a gente no WhatsApp: a gente ajusta, e o valor novo vale a partir da próxima cobrança." },
      { botao: { texto: "Falar com a DumTech", link: `https://wa.me/${amb.whatsapp}` } },
      { aviso: IGNORE },
    ]);
  },

  lembreteTeste(dados: Dados, amb: Ambiente): Carta {
    const ultimo = dados.tipo === "teste_fim";
    return carta(amb, dados, "Teste grátis",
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
    return carta(amb, dados, "Teste grátis", "Seu teste grátis ganhou mais dias", "Seu teste ganhou mais dias", [
      { p: "Liberamos mais alguns dias de teste para você. Aproveite para conhecer tudo com calma!" },
      { resumo: [["Seu teste agora vai até", dataCurta(dados.ate)]] },
      { p: "O DumTech Hub recebe a data nova sozinho em alguns minutos." },
    ]);
  },

  pedidoCancelamento(dados: Dados, amb: Ambiente): Carta {
    const link = `${paginaDaAssinatura(amb)}?c=${encodeURIComponent(String(dados.codigo ?? ""))}`;
    return carta(amb, dados, "Assinatura", "Confirme o cancelamento da sua assinatura DumTech",
                 "Confirme o cancelamento", [
      { p: "Recebemos um pedido para cancelar a assinatura da DumTech ligada a este e-mail." },
      { p: "Para continuar, é só clicar no botão abaixo. Lá você vê até quando o programa segue funcionando, e o cancelamento só acontece quando você confirmar." },
      { botao: { texto: "Revisar e cancelar", link } },
      { aviso: "Este link vale por 24 horas. Não pediu isso? Pode ignorar este e-mail: a sua assinatura continua normalmente." },
    ], "Falta só um clique para confirmar.");
  },
};
