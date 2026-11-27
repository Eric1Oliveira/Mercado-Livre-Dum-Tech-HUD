// O plano mensal da DumTech. Regra de negocio pura (sem tela, sem rede),
// testada em tests/plano.test.mjs.
//
//   planos          nome, modulos (qualquer combinacao), preco e de/por - o
//                   Eric monta no painel. Desde 27/11/2026 o site vende SO
//                   plano: nao ha mais modulo avulso (o "monte o seu" saiu)
//   cupom           libera um plano (normalmente escondido) com preco proprio
//   so a base       a rede de seguranca de quando nao ha plano nenhum: a
//                   pagina vende a base sozinha (o "montado" sem adicionais)
//
// Tudo que vale dinheiro vem do banco (dumtech_mensalidade_publica) e e
// recalculado la no cadastro: o que esta aqui e o que a pessoa VE. O padrao
// abaixo e so a rede de seguranca para a pagina pintar na hora (os precos de
// 04/11/2026: base 49,90 e adicional 19,90).

import { MODULOS } from "./dados.js";

export const CONFIG_PADRAO = Object.freeze({
  precoBase: 49.9,
  diasTeste: 7,
  computadores: 1,
  base: ["VENDAS", "ESTOQUE", "FINANCEIRO"],
  adicionais: [
    { codigo: "CLIENTES", preco: 19.9 },
    { codigo: "ORCAMENTOS", preco: 19.9 },
    { codigo: "ORDENS", preco: 19.9 },
    { codigo: "AGENDA", preco: 19.9 },
  ],
  planos: [],
  combinacoes: null, // null = ainda nao sabemos: o servidor decide no cadastro
  automatica: false, // cobranca no cartao pelo Mercado Pago (so o servidor liga)
  local: true,
});

const CODIGO = /^[A-Z][A-Z0-9_]{1,30}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const numero = (valor) => (Number.isFinite(Number(valor)) && Number(valor) >= 0 ? Number(valor) : null);

export const nomeDoModulo = (codigo) => MODULOS.find((m) => m.codigo === codigo)?.nome ?? codigo;

/** A resposta do servidor, conferida. Qualquer coisa torta vira null (fica o padrao). */
export function configDoServidor(bruto) {
  const base = numero(bruto?.preco_base);
  if (!bruto?.ok || base === null) return null;
  const codigos = (lista) => (Array.isArray(lista) ? lista.map(String).filter((c) => CODIGO.test(c)) : []);
  const inteiro = (valor, padrao) => (Number.isInteger(Number(valor)) && Number(valor) > 0 ? Number(valor) : padrao);
  return {
    precoBase: base,
    diasTeste: inteiro(bruto.dias_teste, CONFIG_PADRAO.diasTeste),
    computadores: inteiro(bruto.computadores, CONFIG_PADRAO.computadores),
    base: codigos(bruto.base),
    adicionais: (Array.isArray(bruto.adicionais) ? bruto.adicionais : [])
      .filter((a) => CODIGO.test(String(a?.codigo)) && numero(a?.preco) !== null)
      .map((a) => ({ codigo: String(a.codigo), preco: numero(a.preco) })),
    planos: (Array.isArray(bruto.planos) ? bruto.planos : [])
      .filter((p) => UUID.test(String(p?.id)) && numero(p?.preco) !== null && String(p?.nome ?? "").trim())
      .map((p) => ({
        id: String(p.id),
        nome: String(p.nome).slice(0, 60),
        descricao: String(p.descricao ?? "").slice(0, 240),
        modulos: codigos(p.modulos),
        preco: numero(p.preco),
        precoCheio: numero(p.preco_cheio),
        promoRotulo: String(p.promo_rotulo ?? "").slice(0, 40),
        promoAte: /^\d{4}-\d{2}-\d{2}$/.test(String(p.promo_ate)) ? String(p.promo_ate) : "",
        destaque: p.destaque === true,
        assinavel: p.assinavel === true,
      })),
    combinacoes: new Set((Array.isArray(bruto.combinacoes) ? bruto.combinacoes : []).map(String)),
    automatica: bruto.automatica === true,
    local: false,
  };
}

/** A chave de uma combinacao: igual a do banco (ordem alfabetica, com "+"). */
export function chaveCombinacao(adicionais = []) {
  return [...new Set(adicionais.map((c) => String(c).trim().toUpperCase()).filter(Boolean))].sort().join("+");
}

// --------------------------------------------------------------- o estado --
// plano = { config, escolha: { tipo: "pronto", id } | { tipo: "montado", adicionais: [] }, cupom }
// Sem escolha feita, vale o recomendado (senao o primeiro). "montado" so
// aparece quando nao ha plano nenhum.

/** O plano que ja vem escolhido: o recomendado, senao o primeiro. */
export function planoPadrao(config) {
  return (config.planos.find((p) => p.destaque) ?? config.planos[0])?.id ?? null;
}

export function criarPlano(config = CONFIG_PADRAO, id = null) {
  const escolhido = config.planos.some((p) => p.id === id) ? id : planoPadrao(config);
  return {
    config,
    escolha: escolhido ? { tipo: "pronto", id: escolhido } : { tipo: "montado", adicionais: [] },
    cupom: null,
  };
}

/** A resposta do servidor chegou: a escolha que ainda existe fica; o cupom tambem. */
export function comConfig(plano, config) {
  const id = plano.escolha.tipo === "pronto" ? plano.escolha.id : null;
  return { ...criarPlano(config, id), cupom: plano.cupom };
}

export function escolherPronto(plano, id) {
  if (!plano.config.planos.some((p) => p.id === id)) return plano;
  return { ...plano, escolha: { tipo: "pronto", id }, cupom: null };
}

/** O cupom conferido pelo servidor ({ codigo, descricao, plano }). */
export function aplicarCupom(plano, resposta) {
  const [cupomPlano] = configDoServidor({ ok: true, preco_base: 0, planos: [resposta?.plano] })?.planos ?? [];
  if (!resposta?.ok || !cupomPlano) return plano;
  return { ...plano, cupom: { codigo: String(resposta.codigo), descricao: String(resposta.descricao ?? ""), plano: cupomPlano } };
}

export function tirarCupom(plano) {
  return { ...plano, cupom: null };
}

export function codigoDeCupom(texto) {
  const codigo = String(texto ?? "").trim().toUpperCase();
  return /^[A-Z0-9_-]{3,32}$/.test(codigo) ? codigo : "";
}

// --------------------------------------------------------------- o resumo --
/**
 * O que o cupom de balcao mostra e o que vai no cadastro:
 * { tipo, nome, modulos, adicionais, linhas[{texto, valor, detalhe}], total, totalCheio, rotulo, ate,
 *   assinavel, pedido{plano, cupom, adicionais} }
 */
export function resumo(plano) {
  const { config } = plano;
  const pronto = plano.cupom?.plano
    ?? (plano.escolha.tipo === "pronto" ? config.planos.find((p) => p.id === plano.escolha.id) : null);

  if (pronto) {
    const linhas = [{ texto: pronto.nome, valor: pronto.preco, detalhe: pronto.modulos.map(nomeDoModulo).join(" · ") }];
    if (plano.cupom) linhas.push({ texto: `Cupom ${plano.cupom.codigo}`, valor: null, detalhe: plano.cupom.descricao });
    return {
      tipo: plano.cupom ? "cupom" : "pronto",
      nome: pronto.nome,
      modulos: pronto.modulos,
      adicionais: pronto.modulos.filter((c) => config.adicionais.some((a) => a.codigo === c)),
      linhas,
      total: pronto.preco,
      totalCheio: pronto.precoCheio,
      rotulo: pronto.precoCheio ? pronto.promoRotulo : "",
      ate: pronto.precoCheio ? pronto.promoAte : "",
      assinavel: pronto.assinavel,
      pedido: plano.cupom ? { plano: null, cupom: plano.cupom.codigo, adicionais: [] }
                          : { plano: pronto.id, cupom: "", adicionais: [] },
    };
  }

  const adicionais = plano.escolha.adicionais ?? [];
  const precoDe = (codigo) => config.adicionais.find((a) => a.codigo === codigo)?.preco ?? 0;
  const linhas = [
    { texto: "Plano base", valor: config.precoBase, detalhe: config.base.map(nomeDoModulo).join(" · ") },
    ...adicionais.map((codigo) => ({ texto: `+ ${nomeDoModulo(codigo)}`, valor: precoDe(codigo), detalhe: "" })),
  ];
  const total = Math.round(linhas.reduce((soma, l) => soma + (l.valor ?? 0), 0) * 100) / 100;
  return {
    tipo: "montado",
    nome: adicionais.length ? `Plano base + ${adicionais.map(nomeDoModulo).join(", ")}` : "Plano base",
    modulos: [...config.base, ...adicionais],
    adicionais,
    linhas,
    total,
    totalCheio: null,
    rotulo: "",
    ate: "",
    // cartao ligado: qualquer combinacao; senao, so a que tem link (ou o servidor decide)
    assinavel: config.automatica === true || config.combinacoes === null
      || config.combinacoes.has(chaveCombinacao(adicionais)),
    pedido: { plano: null, cupom: "", adicionais },
  };
}

// compatibilidade com quem so quer o numero
export const valorDoMes = (plano) => resumo(plano).total;
export const assinavel = (plano) => resumo(plano).assinavel;

export function dinheiro(valor) {
  return Number(valor || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** "R$ 89,90" -> partes para desenhar o preco grande: { inteiro: "89", centavos: "90" }. */
export function partesDoPreco(valor) {
  const [inteiro, centavos] = Number(valor || 0).toFixed(2).split(".");
  return { inteiro: Number(inteiro).toLocaleString("pt-BR"), centavos };
}

// -------------------------------------------------------- os cartoes ------
// A ordem das linhas de modulo: a mesma em todo cartao, para as linhas
// baterem de um cartao para o outro. O que mais planos tem vem primeiro, e o
// cartao vira uma escada: o de cima tem tudo do de baixo e mais um degrau.
const ORDEM_DA_VITRINE = ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORCAMENTOS", "AGENDA", "ORDENS"];

/** Os modulos que algum plano tem, na ordem das linhas dos cartoes. */
export function modulosDaVitrine(planos = []) {
  const conta = new Map();
  for (const p of planos) for (const c of new Set(p.modulos)) conta.set(c, (conta.get(c) ?? 0) + 1);
  const posicao = (c) => (ORDEM_DA_VITRINE.includes(c) ? ORDEM_DA_VITRINE.indexOf(c) : ORDEM_DA_VITRINE.length);
  return [...conta.keys()].sort((a, b) => conta.get(b) - conta.get(a) || posicao(a) - posicao(b) || a.localeCompare(b));
}

const conjunto = (codigos = []) => [...new Set(codigos.map((c) => String(c).trim().toUpperCase()).filter(Boolean))];

/**
 * O plano mais barato que tem todos estes modulos: e para onde vai o "Fazer
 * upgrade" de um modulo, dentro do Hub (?kit=agenda). null = nenhum tem.
 */
export function planoQueCobre(config, modulos = []) {
  const pedidos = conjunto(modulos);
  if (!pedidos.length) return null;
  const servem = config.planos.filter((p) => pedidos.every((c) => p.modulos.includes(c)));
  return servem.reduce((melhor, p) => (!melhor || p.preco < melhor.preco ? p : melhor), null)?.id ?? null;
}

/** O plano de quem ja assina: o que tem exatamente os modulos dele. */
export function planoAtual(config, produtos = []) {
  const chave = conjunto(produtos).sort().join("+");
  if (!chave) return null;
  return config.planos.find((p) => conjunto(p.modulos).sort().join("+") === chave)?.id ?? null;
}

/** Quanto a promocao tira, em % inteiro (0 = sem promocao). */
export function descontoDe(preco, precoCheio) {
  if (!(Number(precoCheio) > Number(preco)) || !(Number(preco) >= 0)) return 0;
  return Math.round((1 - Number(preco) / Number(precoCheio)) * 100);
}

/** O menor preco por mes que a pagina vende ("a partir de"). */
export function precoInicial(config) {
  const precos = config.planos.map((p) => p.preco).filter((v) => Number.isFinite(v));
  return precos.length ? Math.min(...precos) : config.precoBase;
}

/**
 * Quem chegou: novo (visitante), mensal (teste ou assinante) ou vitalicio.
 * O vitalicio nunca e empurrado para a mensalidade: a pagina mostra o WhatsApp.
 */
export function perfil(cliente) {
  const tipo = String(cliente?.tipo || "");
  if (tipo === "vitalicia") return "vitalicio";
  if (tipo === "assinatura" || tipo === "teste") return "mensal";
  return "novo";
}

/** Confere o formulario antes de ir ao servidor. Devolve a mensagem, ou "". */
export function problemaNoCadastro({ nome = "", email = "", whatsapp = "" } = {}) {
  if (!String(nome).trim()) return "Conte para a gente o seu nome ou o da sua empresa.";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(email).trim())) {
    return "Confira o e-mail: é por ele que a sua chave chega.";
  }
  const digitos = String(whatsapp).replace(/\D/g, "");
  if (digitos && digitos.length < 10) return "Confira o WhatsApp: coloque o DDD e o número.";
  return "";
}
